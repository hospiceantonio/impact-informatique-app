-- =========================================================
-- BIZZOO 4.18.1 — Une commande réserve ses pièces, le temps de payer
-- (supabase/reserve-stock.sql)
-- =========================================================
-- LE 26 DÉCEMBRE 2026, trois tickets en stock, 141 payés : le stock ne
-- baisse qu'au paiement, et 285 commandes sont passées en une minute,
-- avant le premier versement confirmé.
--
-- Désormais une commande à payer garde ses pièces DIX MINUTES, comptées
-- depuis la commande puis depuis chaque demande de paiement. Passé ce
-- délai, elles reviennent aux autres ; payer redemande alors sa réserve.
--
-- « sur commande » et approvisionnement : pas de plafond, donc rien à
-- réserver, comme avant. Le stock affiché ne change pas : seul le
-- paiement le fait baisser.
--
-- UN VERROU PAR PRODUIT (advisory) : deux commandes simultanées de la
-- dernière pièce passent l'une après l'autre, et la seconde voit la
-- première. Toujours dans le même ordre : pas d'attente croisée.

alter table public.commandes add column if not exists acompte int;
alter table public.commandes add column if not exists reserve_jusqua timestamptz;
alter table public.commandes add column if not exists tentative_le timestamptz;
alter table public.commandes add column if not exists fournisseur_ref text not null default '';
create index if not exists commandes_reserve_idx on public.commandes (reserve_jusqua)
  where etat = 'a_payer' and reserve_jusqua is not null;

-- Les pièces d'un produit que d'AUTRES commandes sont en train de payer.
create or replace function public.pieces_reservees(produit text, sauf text) returns int
language sql stable security definer set search_path = public as $$
  select coalesce(sum(l.quantite), 0)::int
    from public.commandes c join public.commande_lignes l on l.commande_id = c.id
   where c.etat = 'a_payer' and c.reserve_jusqua > now() and c.id <> coalesce(sauf, '')
     and l.produit_id = produit and l.etat <> 'annulee';
$$;
revoke all on function public.pieces_reservees(text, text) from public, anon, authenticated;

-- (3.75.0, 4.18.1) Ce qui manque à une commande pour être livrée.
-- « reserve » : la pièce existe, mais un autre client est en train de la payer.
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
revoke all on function public.manquants_de_commande(text) from public, anon, authenticated;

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
revoke all on function public.verrouiller_produits(text) from public, anon, authenticated;

-- Le même client recommence : son panier d'avant ne le bloque pas, sauf si
-- un paiement vient de partir.
create or replace function public.liberer_reserves(cible text) returns void
language sql volatile security definer set search_path = public as $$
  update public.commandes c set reserve_jusqua = null
    from public.commandes n
   where n.id = cible and n.client_id is not null
     and c.client_id = n.client_id and c.id <> n.id and c.etat = 'a_payer' and c.reserve_jusqua > now()
     and (c.tentative_le is null or c.tentative_le < now() - interval '30 minutes');
$$;
revoke all on function public.liberer_reserves(text) from public, anon, authenticated;

-- ---------- 1. À la commande ----------
-- Tôt et sans verrou : quand tout est déjà réservé, inutile de calculer
-- la livraison pour refuser à la fin.
create or replace function public.ligne_deja_reservee() returns trigger
language plpgsql security definer set search_path = public as $$
declare p record;
begin
  perform public.liberer_reserves(new.commande_id);
  select pr.nom, greatest(coalesce(pr.stock, 0), 0) as stock into p from public.produits pr
   where pr.id = new.produit_id and not coalesce(pr.sur_commande, false)
     and (pr.appro_le is null or pr.appro_le < current_date);
  -- Plus que le stock lui-même : « creer_commande » le dit, avec le chiffre.
  if found and new.quantite <= p.stock
     and new.quantite > p.stock - public.pieces_reservees(new.produit_id, new.commande_id) then
    raise exception '« % » : d''autres clients sont en train de payer les dernières pièces. Réessayez dans 10 minutes.', p.nom
      using errcode = 'P0001';
  end if;
  return new;
end $$;
revoke all on function public.ligne_deja_reservee() from public, anon, authenticated;
drop trigger if exists lignes_00_reserve on public.commande_lignes;
create trigger lignes_00_reserve before insert on public.commande_lignes
  for each row execute function public.ligne_deja_reservee();

-- « creer_commande » finit toujours par poser l'acompte : c'est là, lignes
-- et prix connus, que la commande prend sa réserve ou se refuse.
create or replace function public.commande_reserve() returns trigger
language plpgsql security definer set search_path = public as $$
declare manque jsonb;
begin
  if new.etat <> 'a_payer' or old.acompte is not null or new.acompte is null then return new; end if;
  perform public.liberer_reserves(new.id);
  perform public.verrouiller_produits(new.id);
  select m into manque from jsonb_array_elements(public.manquants_de_commande(new.id)) m limit 1;
  if manque is not null then
    raise exception '« % » : d''autres clients sont en train de payer les dernières pièces. Réessayez dans 10 minutes.', manque ->> 'nom'
      using errcode = 'P0001';
  end if;
  new.reserve_jusqua := now() + interval '10 minutes';
  return new;
end $$;
revoke all on function public.commande_reserve() from public, anon, authenticated;
drop trigger if exists commandes_zz_reserve on public.commandes;
create trigger commandes_zz_reserve before update of acompte on public.commandes
  for each row execute function public.commande_reserve();

-- ---------- 2. Au paiement ----------
-- La fonction « feexpay » l'appelle juste avant de faire sonner le
-- téléphone. Rien ne manque : la réserve repart pour dix minutes.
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
revoke all on function public.reserver_commande(text) from public, anon, authenticated;
grant execute on function public.reserver_commande(text) to service_role;

-- ---------- (4.18.2) 3. Une demande partie garde ses pièces ----------
-- Une demande Mobile Money déjà sur le téléphone ne se rappelle pas : tant
-- que le client peut encore la valider, personne d'autre n'a ses pièces.
-- Trente minutes : le versement le plus lent constaté en a pris vingt et une.
create or replace function public.commande_demande_partie() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if new.etat = 'a_payer' and new.tentative_le is not null
     and new.tentative_le is distinct from old.tentative_le then
    new.reserve_jusqua := now() + interval '30 minutes';
  end if;
  return new;
end $$;
revoke all on function public.commande_demande_partie() from public, anon, authenticated;
drop trigger if exists commandes_zz_demande on public.commandes;
create trigger commandes_zz_demande before update of tentative_le on public.commandes
  for each row execute function public.commande_demande_partie();

-- FeexPay dit « FAILED » : plus rien à attendre, les pièces repartent tout
-- de suite. Seulement si c'est bien la DERNIÈRE demande de la commande.
create or replace function public.liberer_commande(cible text, reference_vue text) returns boolean
language plpgsql volatile security definer set search_path = public as $$
declare fait int;
begin
  perform set_config('bizzoo.interne', 'oui', true);
  update public.commandes set reserve_jusqua = null
   where id = cible and etat = 'a_payer' and fournisseur_ref = reference_vue
     and coalesce(reference_vue, '') <> '' and reserve_jusqua is not null;
  get diagnostics fait = row_count;
  perform set_config('bizzoo.interne', '', true);
  return fait > 0;
end $$;
revoke all on function public.liberer_commande(text, text) from public, anon, authenticated;
grant execute on function public.liberer_commande(text, text) to service_role;
