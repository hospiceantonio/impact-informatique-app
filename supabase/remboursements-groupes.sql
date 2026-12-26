-- =========================================================
-- BIZZOO — rembourser plusieurs clients d'un coup (4.18.3)
--
-- Une vente dépasse le stock : cent clients ont payé, il faut leur rendre
-- leur argent. Un « lot » porte la liste ; la fonction Edge
-- « rembourser-lot » envoie, un client à la fois, par FeexPay.
--
-- CE QUI NE SE DISCUTE PAS :
--  - UNE COMMANDE N'EST DANS QU'UN LOT, UNE FOIS (unique), et ne part que
--    si rien ne lui a déjà été rendu : personne n'est remboursé deux fois.
--  - LE MONTANT vient de la commande (ce qui a été versé), le numéro est
--    celui QUI A PAYÉ, pas celui de la commande.
--  - UN SEUL ENVOI D'ESSAI d'abord : tant qu'aucun remboursement du lot
--    n'est constaté « payé », un second ne part pas.
--  - « Payé » ne s'écrit que sur la parole de FeexPay (service_role), ou
--    par le superadministrateur qui donne la référence.
--  - Remboursée, la commande passe « annulée » : personne ne la livre.
--    Le stock n'y gagne rien : les pièces vendues en trop n'existent pas.
--
-- Tout est réservé au superadministrateur.
-- =========================================================
-- Empruntées à schema.sql, telles quelles.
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

create or replace function public.rh_audit_qui(compte uuid) returns text
language sql stable security definer set search_path = public as $$
  select coalesce(
    (select nullif(btrim(coalesce(e.prenoms, '') || ' ' || coalesce(e.nom, '')), '')
       from public.rh_employes e where e.compte_id = compte
      order by (e.etat = 'actif') desc limit 1),
    (select coalesce(nullif(btrim(p.nom), ''), p.email) from public.profils p where p.id = compte),
    'Compte ' || left(compte::text, 8));
$$;

create or replace function public.rh_tel_masque(t text) returns text
language sql immutable set search_path = public as $$
  select case when length(regexp_replace(coalesce(t, ''), '\D', '', 'g')) < 4 then ''
              else '•••• ' || right(regexp_replace(t, '\D', '', 'g'), 4) end;
$$;

create table if not exists public.remb_lots (
  id      bigint generated always as identity primary key,
  nom     text not null,
  cree_le timestamptz not null default now()
);
create table if not exists public.remb_envois (
  id          uuid primary key default gen_random_uuid(),
  lot_id      bigint not null references public.remb_lots(id),
  commande_id text not null unique,
  numero      text not null,
  client      text not null default '',
  montant     bigint not null check (montant > 0),
  reseau      text not null check (reseau in ('mtn', 'moov', 'celtiis')),
  telephone   text not null check (telephone ~ '\A01[0-9]{8}\Z'),
  statut      text not null default 'a_envoyer'
              check (statut in ('a_envoyer', 'envoi', 'envoye', 'incertain', 'paye', 'echoue', 'exclu')),
  reference   text not null default '',
  message     text not null default '',
  par_nom     text not null default '',
  traite_le   timestamptz,
  conclu_le   timestamptz,
  journal     jsonb not null default '[]'::jsonb
);
create index if not exists remb_envois_lot on public.remb_envois (lot_id, statut);
alter table public.remb_lots enable row level security;
alter table public.remb_envois enable row level security;
-- Aucune règle : tout passe par les fonctions ci-dessous.
revoke all on table public.remb_lots, public.remb_envois from public, anon, authenticated;
grant all on table public.remb_lots, public.remb_envois to service_role;

/** Ce qui empêche de rembourser cette commande en entier, ou null. */
create or replace function public.remb_empeche(cible text, attendu bigint) returns text
language plpgsql stable security definer set search_path = public as $$
declare c public.commandes%rowtype;
begin
  select * into c from public.commandes where id = cible;
  if not found then return 'Commande introuvable'; end if;
  if c.paye_le is null or c.etat <> 'payee' then return 'La commande n''est pas « payée »'; end if;
  if coalesce(c.verse, 0) <> attendu then return 'Le montant versé a changé'; end if;
  if exists (select 1 from public.rh_remboursements r where r.commande_id = cible) then
    return 'Un remboursement est déjà noté';
  end if;
  if exists (select 1 from public.commande_lignes l where l.commande_id = cible
                and l.etat in ('en_livraison', 'remise')) then
    return 'La commande est partie en livraison';
  end if;
  return null;
end $$;

/** Créer un lot : [{numero, reseau, telephone}]. Tout passe, ou rien. */
create or replace function public.remb_lot_creer(v_nom text, v_lignes jsonb) returns bigint
language plpgsql security definer set search_path = public as $$
declare
  lot bigint;
  x jsonb;
  c public.commandes%rowtype;
  non text;
begin
  insert into public.remb_lots (nom) values (btrim(v_nom)) returning id into lot;
  for x in select e from jsonb_array_elements(v_lignes) e loop
    select * into c from public.commandes where numero = x ->> 'numero';
    if not found then raise exception 'Commande % introuvable', x ->> 'numero'; end if;
    non := public.remb_empeche(c.id, coalesce(c.verse, 0)::bigint);
    if non is not null then raise exception '% : %', c.numero, non; end if;
    insert into public.remb_envois (lot_id, commande_id, numero, client, montant, reseau, telephone)
    values (lot, c.id, c.numero, coalesce(c.client_nom, ''), c.verse, x ->> 'reseau', x ->> 'telephone');
  end loop;
  return lot;
end $$;

/** Les lots et leurs lignes. Rien pour un autre que le superadministrateur. */
create or replace function public.remb_lots_liste() returns jsonb
language plpgsql stable security definer set search_path = public as $$
begin
  if not public.est_super() then return '[]'::jsonb; end if;
  return (select coalesce(jsonb_agg(jsonb_build_object('id', l.id, 'nom', l.nom, 'cree_le', l.cree_le,
      'lignes', (select coalesce(jsonb_agg(jsonb_build_object('id', e.id, 'commande', e.commande_id,
          'numero', e.numero, 'client', e.client, 'montant', e.montant, 'reseau', e.reseau,
          'telephone', e.telephone, 'reference', e.reference, 'message', e.message, 'conclu_le', e.conclu_le,
          'statut', case when e.statut = 'envoi' and e.traite_le < now() - interval '10 minutes'
                         then 'incertain' else e.statut end) order by e.numero), '[]')
        from public.remb_envois e where e.lot_id = l.id)) order by l.id desc), '[]')
    from public.remb_lots l);
end $$;

/** Appelée par « rembourser-lot » AVEC LE JETON du superadministrateur.
    La ligne passe à « envoi » d'un coup : deux clics, un seul envoi. */
create or replace function public.remb_preparer(envoi uuid) returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  e public.remb_envois%rowtype;
  non text;
begin
  if not public.est_super() then
    raise exception 'Seul le superadministrateur lance un remboursement';
  end if;
  select * into e from public.remb_envois where id = envoi;
  if not found then raise exception 'Remboursement introuvable'; end if;
  -- Un seul à la fois par lot : la règle de l'essai se lit sans course.
  perform 1 from public.remb_lots where id = e.lot_id for update;
  select * into e from public.remb_envois where id = envoi for update;
  if e.statut not in ('a_envoyer', 'echoue') then
    raise exception 'Ce remboursement est déjà parti, ou mis de côté';
  end if;
  if not exists (select 1 from public.remb_envois x where x.lot_id = e.lot_id and x.statut = 'paye' and x.reference <> ''
                    and x.journal @> '[{"issue": "paye"}]'::jsonb)
     and exists (select 1 from public.remb_envois x where x.lot_id = e.lot_id
                    and x.statut in ('envoi', 'envoye', 'incertain')) then
    raise exception 'L''essai n''est pas encore confirmé par FeexPay : attendez qu''il soit « Remboursé »';
  end if;
  perform pg_advisory_xact_lock(hashtext('rh_rembourser:' || e.commande_id));
  non := public.remb_empeche(e.commande_id, e.montant);
  if non is not null then raise exception '% : %', e.numero, non; end if;
  update public.remb_envois
     set statut = 'envoi', reference = '', message = '', traite_le = now(), conclu_le = null,
         par_nom = coalesce(public.rh_audit_qui(auth.uid()), '')
   where id = envoi;
  return jsonb_build_object('id', e.id, 'numero', e.numero, 'montant', e.montant,
    'reseau', e.reseau, 'telephone', e.telephone);
end $$;

/** L'argent est rendu : on le note, la commande s'annule, le client le sait. */
create or replace function public.remb_conclure(envoi uuid) returns void
language plpgsql security definer set search_path = public as $$
declare e public.remb_envois%rowtype;
begin
  select * into e from public.remb_envois where id = envoi;
  insert into public.rh_remboursements (commande_id, montant, mode, reference, note, par_nom)
  values (e.commande_id, e.montant, 'mobile_money', left(e.reference, 80), 'Remboursement groupé', e.par_nom);
  begin
    -- D'abord oublier les pièces : l'annulation remettrait en vente du
    -- stock qui n'existe pas.
    update public.commande_lignes set stock_pris = 0 where commande_id = e.commande_id and stock_pris > 0;
    perform set_config('bizzoo.interne', 'oui', true);
    update public.commandes set etat = 'annulee' where id = e.commande_id and etat = 'payee';
    perform set_config('bizzoo.interne', '', true);
    perform public.notifier(array[c.client_id], 'commande_annulee', 'Vous êtes remboursé',
      'Commande ' || e.numero || ' : ' || e.montant || ' FCFA renvoyés sur le numéro qui a payé (' ||
        public.rh_tel_masque(e.telephone) || ').', '#/commande/' || c.id, c.id, null, true)
      from public.commandes c where c.id = e.commande_id and c.client_id is not null;
  exception when others then
    -- L'argent est parti : cela s'écrit, quoi qu'il arrive au reste.
    perform set_config('bizzoo.interne', '', true);
    raise warning 'remb_conclure(%) : %', e.numero, sqlerrm;
  end;
end $$;

/** Ce que FeexPay a répondu. Service seulement. */
create or replace function public.remb_resultat(envoi uuid, issue text, reference text default '',
  message text default '', trace jsonb default '{}'::jsonb) returns text
language plpgsql security definer set search_path = public as $$
declare e public.remb_envois%rowtype;
begin
  select * into e from public.remb_envois where id = envoi for update;
  if not found then raise exception 'Remboursement introuvable'; end if;
  if not ((e.statut = 'envoi' and issue in ('a_envoyer', 'envoye', 'incertain', 'echoue'))
          or (e.statut in ('envoye', 'incertain') and issue in ('paye', 'echoue'))) then
    update public.remb_envois set journal = journal || jsonb_build_array(jsonb_build_object(
      'le', now(), 'ignore', issue, 'trace', coalesce(trace, '{}'::jsonb))) where id = envoi;
    return e.statut;
  end if;
  update public.remb_envois x
     set statut = issue,
         reference = coalesce(nullif(left(btrim(remb_resultat.reference), 120), ''), x.reference),
         message = left(coalesce(remb_resultat.message, ''), 300),
         conclu_le = case when issue in ('paye', 'echoue') then now() end,
         journal = x.journal || jsonb_build_array(jsonb_build_object(
           'le', now(), 'issue', issue, 'trace', coalesce(trace, '{}'::jsonb)))
   where x.id = envoi;
  if issue = 'paye' then perform public.remb_conclure(envoi); end if;
  return issue;
end $$;

/** Ce qui reste à constater chez FeexPay. Service seulement. */
create or replace function public.remb_a_verifier() returns jsonb
language sql stable security definer set search_path = public as $$
  select coalesce(jsonb_agg(jsonb_build_object('id', id, 'reference', reference, 'montant', montant)), '[]')
    from public.remb_envois where statut in ('envoye', 'incertain') and reference <> '';
$$;

/** Le superadministrateur tranche : déjà rendu à la main (avec la
    référence), ou, pour un envoi incertain, rien n'est parti. */
create or replace function public.remb_trancher(envoi uuid, rendu boolean, constat text) returns void
language plpgsql security definer set search_path = public as $$
declare
  e public.remb_envois%rowtype;
  doute boolean;
begin
  if not public.est_super() then raise exception 'Réservé au superadministrateur'; end if;
  if length(btrim(coalesce(constat, ''))) < 4 then
    raise exception 'Notez la référence, ou ce que vous avez constaté chez FeexPay';
  end if;
  select * into e from public.remb_envois where id = envoi for update;
  if not found then raise exception 'Remboursement introuvable'; end if;
  doute := e.statut = 'incertain' or (e.statut = 'envoi' and e.traite_le < now() - interval '10 minutes')
        or (e.statut = 'envoye' and e.traite_le < now() - interval '1 day');
  if not (doute or (rendu and e.statut in ('a_envoyer', 'echoue', 'exclu'))) then
    raise exception 'Ce remboursement ne se tranche pas à la main maintenant';
  end if;
  if rendu then
    perform pg_advisory_xact_lock(hashtext('rh_rembourser:' || e.commande_id));
    if exists (select 1 from public.rh_remboursements r where r.commande_id = e.commande_id) then
      raise exception 'Un remboursement est déjà noté pour cette commande';
    end if;
  end if;
  update public.remb_envois
     set statut = case when rendu then 'paye' else 'echoue' end,
         reference = case when rendu then left(btrim(constat), 120) else reference end,
         message = case when rendu then 'Noté à la main' else left(btrim(constat), 300) end,
         par_nom = coalesce(public.rh_audit_qui(auth.uid()), ''), conclu_le = now(),
         journal = journal || jsonb_build_array(jsonb_build_object('le', now(), 'tranche_par', auth.uid(),
           'rendu', rendu, 'constat', btrim(constat)))
   where id = envoi;
  if rendu then perform public.remb_conclure(envoi); end if;
end $$;

/** Mettre de côté un client (il garde sa commande), ou le remettre. */
create or replace function public.remb_exclure(envoi uuid, oui boolean) returns void
language plpgsql security definer set search_path = public as $$
begin
  if not public.est_super() then raise exception 'Réservé au superadministrateur'; end if;
  update public.remb_envois set statut = case when oui then 'exclu' else 'a_envoyer' end
   where id = envoi and statut = any (case when oui then array['a_envoyer', 'echoue'] else array['exclu'] end);
  if not found then raise exception 'Ce remboursement est déjà parti'; end if;
end $$;

do $$
declare f text;
begin
  foreach f in array array['remb_lots_liste()', 'remb_preparer(uuid)', 'remb_trancher(uuid, boolean, text)',
                           'remb_exclure(uuid, boolean)'] loop
    execute format('revoke all on function public.%s from public, anon', f);
    execute format('grant execute on function public.%s to authenticated, service_role', f);
  end loop;
  foreach f in array array['remb_empeche(text, bigint)', 'remb_lot_creer(text, jsonb)', 'remb_conclure(uuid)',
                           'remb_resultat(uuid, text, text, text, jsonb)', 'remb_a_verifier()'] loop
    execute format('revoke all on function public.%s from public, anon, authenticated', f);
    execute format('grant execute on function public.%s to service_role', f);
  end loop;
  -- Toutes les 10 minutes, ce qui est en cours se revérifie chez FeexPay.
  if exists (select 1 from pg_extension where extname = 'pg_cron')
     and exists (select 1 from pg_extension where extname = 'pg_net') then
    perform cron.schedule('remboursements-verifier', '*/10 * * * *',
      'select net.http_post(''https://rrwzegmrmvvkmzfoiitb.supabase.co/functions/v1/rembourser-lot'', ''{"action":"verifier_tout"}''::jsonb, ''{}''::jsonb, ''{"Content-Type": "application/json"}''::jsonb, 60000) where exists (select 1 from public.remb_envois where statut in (''envoye'', ''incertain'') and reference <> '''')');
  end if;
end $$;
