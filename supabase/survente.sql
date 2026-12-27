-- =========================================================
-- BIZZOO 4.19.0 — Deux protections contre la survente
-- (supabase/survente.sql, après reserve-stock.sql)
-- =========================================================
-- 1. UNE LIMITE PAR CLIENT (« max_client ») : un produit en vente flash se
--    limite à une pièce par personne. On compte ce que le même client — son
--    compte, ou son numéro de téléphone — a déjà payé ou est en train de
--    payer DEPUIS QUE LA LIMITE EST POSÉE. La retirer puis la remettre
--    repart de zéro.
-- 2. L'ARRÊT AUTOMATIQUE (« survente_le ») : une commande payée au-delà du
--    stock coupe la vente. Le produit passe « Non disponible » (« en_pause »,
--    que toutes les applications installées connaissent), et ses commandes en
--    attente ne se paient plus. Un stock corrigé, ou une pièce rendue par une
--    annulation, ne le remet PAS en vente : il faut le décider.

alter table public.commandes add column if not exists acompte int;
alter table public.commandes add column if not exists reserve_jusqua timestamptz;
alter table public.commande_lignes add column if not exists stock_pris int not null default 0;
alter table public.produits add column if not exists en_pause boolean not null default false;
alter table public.produits add column if not exists en_pause_le timestamptz;
alter table public.produits add column if not exists max_client int;
alter table public.produits add column if not exists max_client_depuis timestamptz;
alter table public.produits add column if not exists survente_le timestamptz;
alter table public.produits drop constraint if exists produits_max_client_bornes;
alter table public.produits add constraint produits_max_client_bornes check (max_client between 1 and 99);

-- Empruntées à schema.sql, telles quelles.
create or replace function public.les_superadmins() returns uuid[]
language sql stable security definer set search_path = public as $$
  select coalesce(array_agg(p.id), '{}'::uuid[])
    from public.profils p
   where p.actif and p.role = 'superadministrateur';
$$;
create or replace function public.enseigne_des_commandes() returns uuid[]
language sql stable security definer set search_path = public as $$
  select coalesce(array_agg(p.id), '{}'::uuid[])
    from public.profils p
   where p.actif and p.boutique_id is null and p.peut_commandes
     and p.role in ('administrateur', 'moderateur');
$$;
create or replace function public.equipe_de(cible text) returns uuid[]
language sql stable security definer set search_path = public as $$
  select coalesce(array_agg(p.id), '{}'::uuid[])
    from public.profils p
   where p.actif and cible is not null and p.boutique_id = cible
     and p.role in ('administrateur', 'moderateur');
$$;
create or replace function public.notifier(
  qui uuid[], quoi text, le_titre text, le_corps text,
  le_lien text, la_commande text, la_boutique text, qui_sonne boolean)
returns int
language plpgsql security definer set search_path = public as $$
declare combien int := 0;
begin
  if qui is null or array_length(qui, 1) is null then return 0; end if;
  insert into public.notifications
    (destinataire, type, titre, corps, lien, commande_id, boutique_id, sonne)
  select u, quoi, coalesce(le_titre, ''), coalesce(le_corps, ''),
         coalesce(le_lien, ''), la_commande, la_boutique, coalesce(qui_sonne, false)
    from unnest(qui) as u
   where u is not null
  on conflict do nothing;
  get diagnostics combien = row_count;
  return combien;
end $$;
create or replace function public.pieces_reservees(produit text, sauf text) returns int
language sql stable security definer set search_path = public as $$
  select coalesce(sum(l.quantite), 0)::int
    from public.commandes c join public.commande_lignes l on l.commande_id = c.id
   where c.etat = 'a_payer' and c.reserve_jusqua > now() and c.id <> coalesce(sauf, '')
     and l.produit_id = produit and l.etat <> 'annulee';
$$;
create or replace function public.verrouiller_produits(cible text) returns void
language plpgsql volatile security definer set search_path = public as $$
declare pid text;
begin
  for pid in select distinct l.produit_id from public.commande_lignes l
               join public.produits p on p.id = l.produit_id
              where l.commande_id = cible and not coalesce(p.sur_commande, false)
                and (p.appro_le is null or p.appro_le < current_date)
              order by 1 loop
    perform pg_advisory_xact_lock(4181, hashtext(pid));
  end loop;
end $$;
create or replace function public.manquants_de_commande(cible text) returns jsonb
language sql stable security definer set search_path = public as $$
  select coalesce(jsonb_agg(jsonb_build_object(
           'produit_id', x.pid, 'nom', x.nom, 'demande', x.q, 'reste', greatest(0, x.reste - x.pris),
           'reserve', not x.retire and x.q <= x.reste) order by x.nom), '[]'::jsonb)
    from (
      select l.produit_id as pid, min(coalesce(nullif(p.nom, ''), l.nom)) as nom, sum(l.quantite)::int as q,
             case when p.id is null or coalesce(p.masque, false) then 0
                  else greatest(coalesce(p.stock, 0), 0) end as reste,
             public.pieces_reservees(l.produit_id, cible) as pris,
             (p.id is null or coalesce(p.masque, false)) as retire,
             (coalesce(p.sur_commande, false) or (p.appro_le is not null and p.appro_le >= current_date)) as sans_plafond
        from public.commande_lignes l
        left join public.produits p on p.id = l.produit_id
       where l.commande_id = cible and l.etat <> 'annulee'
       group by l.produit_id, p.id, p.masque, p.stock, p.sur_commande, p.appro_le
    ) x
   where x.retire or (not x.sans_plafond and x.q > x.reste - x.pris);
$$;
create or replace function public.reserver_commande(cible text) returns jsonb
language plpgsql volatile security definer set search_path = public as $$
declare manque jsonb;
begin
  perform public.verrouiller_produits(cible);
  manque := public.manquants_de_commande(cible);
  if manque = '[]'::jsonb then
    perform set_config('bizzoo.interne', 'oui', true);
    update public.commandes set reserve_jusqua = now() + interval '10 minutes'
     where id = cible and etat = 'a_payer';
    perform set_config('bizzoo.interne', '', true);
  end if;
  return manque;
end $$;
revoke all on function public.manquants_de_commande(text), public.reserver_commande(text) from public, anon, authenticated;
grant execute on function public.reserver_commande(text) to service_role;

-- Les deux dates se tiennent toutes seules : personne ne les écrit à la main.
create or replace function public.produit_protections() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if new.max_client is null then
    new.max_client_depuis := null;
  elsif tg_op = 'INSERT' then
    new.max_client_depuis := now();
  else
    new.max_client_depuis := case when old.max_client is null then now() else old.max_client_depuis end;
  end if;
  if not coalesce(new.en_pause, false) then
    new.survente_le := null;                       -- remis en vente
  elsif coalesce(current_setting('bizzoo.survente', true), '') <> 'oui' then
    new.survente_le := case when tg_op = 'UPDATE' then old.survente_le end;
  end if;
  return new;
end $$;
revoke all on function public.produit_protections() from public, anon, authenticated;
drop trigger if exists produits_protections on public.produits;
create trigger produits_protections before insert or update on public.produits
  for each row execute function public.produit_protections();

-- ---------- 1. La limite par client ----------
create or replace function public.limites_depassees(cible text) returns jsonb
language sql stable security definer set search_path = public as $$
  select coalesce(jsonb_agg(jsonb_build_object('produit_id', y.id, 'nom', y.nom, 'demande', y.q,
           'reste', greatest(0, y.max_client - y.deja), 'reserve', false,
           'limite', y.max_client, 'deja', y.deja) order by y.nom), '[]'::jsonb)
    from (
      select x.*, (
          select coalesce(sum(l.quantite), 0)::int
            from public.commande_lignes l join public.commandes o on o.id = l.commande_id
           where l.produit_id = x.id and l.etat <> 'annulee' and o.id <> x.cmd
             and o.cree_le >= x.max_client_depuis
             and (o.etat = 'payee' or (o.etat = 'a_payer' and o.reserve_jusqua > now()))
             and ((x.client_id is not null and o.client_id = x.client_id)
                  or (length(x.tel) >= 8 and right(regexp_replace(o.client_tel, '\D', '', 'g'), 8) = right(x.tel, 8)))
        ) as deja
        from (select p.id, p.nom, p.max_client, p.max_client_depuis, c.id as cmd, c.client_id,
                     regexp_replace(coalesce(c.client_tel, ''), '\D', '', 'g') as tel, sum(l.quantite)::int as q
                from public.commandes c
                join public.commande_lignes l on l.commande_id = c.id and l.etat <> 'annulee'
                join public.produits p on p.id = l.produit_id and p.max_client is not null
               where c.id = cible
               group by p.id, c.id) x
    ) y
   where y.q + y.deja > y.max_client;
$$;
revoke all on function public.limites_depassees(text) from public, anon, authenticated;

-- Deux commandes du même client au même instant passent l'une après l'autre.
create or replace function public.verrouiller_limites(cible text) returns void
language plpgsql volatile security definer set search_path = public as $$
declare pid text;
begin
  for pid in select distinct p.id from public.commande_lignes l join public.produits p on p.id = l.produit_id
              where l.commande_id = cible and p.max_client is not null order by 1 loop
    perform pg_advisory_xact_lock(4190, hashtext(pid));
  end loop;
end $$;
revoke all on function public.verrouiller_limites(text) from public, anon, authenticated;

-- À la commande : après « commandes_zz_reserve », qui a pris les pièces.
create or replace function public.commande_limite() returns trigger
language plpgsql security definer set search_path = public as $$
declare m jsonb;
begin
  if new.etat <> 'a_payer' or old.acompte is not null or new.acompte is null then return new; end if;
  perform public.verrouiller_limites(new.id);
  m := public.limites_depassees(new.id) -> 0;
  if m is not null then
    raise exception '« % » est limité à % par client.%', m ->> 'nom', m ->> 'limite',
      case when (m ->> 'deja')::int > 0 then ' Vous en avez déjà commandé ' || (m ->> 'deja') || '.'
           else ' Réduisez la quantité dans votre panier.' end
      using errcode = 'P0001';
  end if;
  return new;
end $$;
revoke all on function public.commande_limite() from public, anon, authenticated;
drop trigger if exists commandes_zzz_limite on public.commandes;
create trigger commandes_zzz_limite before update of acompte on public.commandes
  for each row execute function public.commande_limite();

-- Au paiement, juste avant de faire sonner le téléphone (fonction « feexpay ») :
-- un produit arrêté ne se paie plus, et deux vieilles commandes du même
-- client ne se paient pas toutes les deux. Sinon, on réserve comme avant.
create or replace function public.reserver_paiement(cible text) returns jsonb
language plpgsql volatile security definer set search_path = public as $$
declare manque jsonb;
begin
  perform public.verrouiller_produits(cible);
  perform public.verrouiller_limites(cible);
  select coalesce(jsonb_agg(jsonb_build_object('produit_id', p.id, 'nom', p.nom, 'demande', x.q,
                                               'reste', 0, 'reserve', false) order by p.nom), '[]'::jsonb)
    into manque
    from (select l.produit_id, sum(l.quantite)::int as q from public.commande_lignes l
           where l.commande_id = cible and l.etat <> 'annulee' group by l.produit_id) x
    join public.produits p on p.id = x.produit_id and p.survente_le is not null;
  if manque = '[]'::jsonb then manque := public.limites_depassees(cible); end if;
  if manque = '[]'::jsonb then return public.reserver_commande(cible); end if;
  return manque;
end $$;
revoke all on function public.reserver_paiement(text) from public, anon, authenticated;
grant execute on function public.reserver_paiement(text) to service_role;

-- ---------- 2. L'arrêt automatique ----------
-- Après « commandes_stock » (l'ordre est celui des noms) : les pièces sont
-- prises, on voit ce qui manquait. RIEN ICI N'EMPÊCHE UN PAIEMENT DE S'ÉCRIRE.
create or replace function public.commande_survente() returns trigger
language plpgsql security definer set search_path = public as $$
declare p record;
begin
  if new.etat is distinct from 'payee' or old.etat = 'payee' then return null; end if;
  for p in select pr.id, pr.nom, pr.boutique_id
             from public.commande_lignes l join public.produits pr on pr.id = l.produit_id
            where l.commande_id = new.id and l.etat <> 'annulee' and l.stock_pris < l.quantite
              and coalesce(pr.stock, 0) <= 0 and not coalesce(pr.sur_commande, false)
              and (pr.appro_le is null or pr.appro_le < current_date) and pr.survente_le is null
            group by pr.id order by pr.id loop
    begin
      perform set_config('bizzoo.survente', 'oui', true);
      update public.produits set en_pause = true, en_pause_le = now(), survente_le = now()
       where id = p.id and survente_le is null;
      perform set_config('bizzoo.survente', '', true);
      perform public.notifier(
        public.equipe_de(p.boutique_id) || public.enseigne_des_commandes() || public.les_superadmins(),
        'stock_insuffisant', 'Vente arrêtée : ' || p.nom,
        'La commande ' || coalesce(new.numero, '') || ' a été payée alors qu''il n''y avait plus assez de pièces. ' ||
          'BIZZOO a arrêté la vente de ce produit. Vérifiez le stock, puis remettez-le en vente depuis sa fiche.',
        '#/produit/' || p.id, null, p.boutique_id, true);
    exception when others then
      perform set_config('bizzoo.survente', '', true);
      raise warning 'commande_survente(%) : %', p.id, sqlerrm;
    end;
  end loop;
  return null;
end $$;
revoke all on function public.commande_survente() from public, anon, authenticated;
drop trigger if exists commandes_survente on public.commandes;
create trigger commandes_survente after update of etat on public.commandes
  for each row execute function public.commande_survente();
