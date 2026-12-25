-- ---------- Le socle de la livraison au kilomètre (3.64.0) ----------
-- Répété dans chaque fichier qui s'en sert : collé seul, il doit se suffire.
-- Les colonnes de la livraison au kilomètre (3.64.0).
alter table public.produits add column if not exists vehicule text not null default 'moto';
alter table public.produits drop constraint if exists produits_vehicule;
alter table public.produits add constraint produits_vehicule check (vehicule in ('moto', 'tricycle'));
alter table public.profils add column if not exists vehicule text not null default 'moto';
alter table public.profils drop constraint if exists profils_vehicule;
alter table public.profils add constraint profils_vehicule check (vehicule in ('moto', 'tricycle'));
alter table public.commandes add column if not exists livraison jsonb;
alter table public.paiement add column if not exists livraison_latitude double precision;
alter table public.paiement add column if not exists livraison_longitude double precision;
alter table public.paiement add column if not exists livraison_adresse text not null default '';
alter table public.paiement add column if not exists livraison_rayon_km int not null default 10;
alter table public.paiement add column if not exists livraison_coef numeric(4,2) not null default 1.3;
alter table public.paiement add column if not exists moto_forfait int not null default 1000;
alter table public.paiement add column if not exists moto_prix_km int not null default 100;
alter table public.paiement add column if not exists tricycle_forfait int not null default 4000;
alter table public.paiement add column if not exists tricycle_prix_km int not null default 500;
alter table public.paiement add column if not exists taux_livreur int not null default 80;
alter table public.paiement drop constraint if exists paiement_livraison_bornes;
alter table public.paiement add constraint paiement_livraison_bornes check (
  (livraison_latitude is null) = (livraison_longitude is null)
  and (livraison_latitude is null or livraison_latitude between -90 and 90)
  and (livraison_longitude is null or livraison_longitude between -180 and 180)
  and livraison_rayon_km between 0 and 500
  and livraison_coef between 1 and 3
  and moto_forfait between 0 and 1000000 and moto_prix_km between 0 and 100000
  and tricycle_forfait between 0 and 1000000 and tricycle_prix_km between 0 and 100000
  and taux_livreur between 0 and 100
  and length(livraison_adresse) <= 200);

create table if not exists public.gains_livreurs (
  commande_id text primary key references public.commandes(id) on delete cascade,
  livreur_id  uuid references public.profils(id) on delete set null,
  frais       bigint not null default 0,
  taux        int not null default 80,
  montant     bigint not null default 0 check (montant >= 0),
  credite_le  timestamptz not null default now()
);
create index if not exists gains_livreur on public.gains_livreurs(livreur_id, credite_le desc);
alter table public.gains_livreurs enable row level security;
revoke all on public.gains_livreurs from anon, authenticated;
-- (3.66.0) UNE LIGNE PAR LIVREUR, et non plus par commande : une commande à
-- l'ancien tarif (frais par boutique) a parfois un livreur par boutique,
-- et chacun touche la part des boutiques qu'il a livrées.
alter table public.gains_livreurs add column if not exists id bigserial;
do $$
begin
  if exists (select 1 from pg_constraint
              where conname = 'gains_livreurs_pkey' and conrelid = 'public.gains_livreurs'::regclass
                and pg_get_constraintdef(oid) = 'PRIMARY KEY (commande_id)') then
    alter table public.gains_livreurs drop constraint gains_livreurs_pkey;
    alter table public.gains_livreurs add constraint gains_livreurs_pkey primary key (id);
  end if;
end $$;
create unique index if not exists gains_livreurs_une_fois on public.gains_livreurs(commande_id, livreur_id);
revoke all on sequence public.gains_livreurs_id_seq from anon, authenticated;

-- (3.73.0) Empruntées plus bas, recopiées telles quelles.
create or replace function public.vendeurs_retrait(commande text, boutique text) returns jsonb
language plpgsql stable security definer set search_path = public as $$
begin
  return coalesce((
    select jsonb_agg(jsonb_build_object(
             'vendeur_id', l.vendeur_id,
             'nom', coalesce(nullif(btrim(vl.nom), ''), nullif(btrim(v.nom), ''), 'Vendeur'),
             'adresse', coalesce(vl.adresse, ''), 'tel', coalesce(nullif(vl.tel, ''), v.tel, ''),
             'indicatif', coalesce(vl.indicatif, '229'),
             'latitude', vl.latitude, 'longitude', vl.longitude,
             'articles', l.articles) order by l.vendeur_id)
      from (select x.vendeur_id,
                   jsonb_agg(jsonb_build_object('nom', coalesce(x.nom, ''), 'quantite', x.quantite)
                             order by x.id) as articles
              from public.commande_lignes x
             where x.commande_id = commande and x.boutique_id = boutique and x.vendeur_id is not null
               and x.etat <> 'annulee'
             group by x.vendeur_id) l
      join public.boutiques b on b.id = boutique and b.vendeurs = 'multiples'
      left join public.profils v on v.id = l.vendeur_id
      left join public.vendeurs_lieux vl on vl.vendeur_id = l.vendeur_id), '[]'::jsonb);
end $$;
revoke all on function public.vendeurs_retrait(text, text) from public, anon, authenticated;

-- (3.70.0) Le devis plus bas lit la distance par la route : la grille
-- et le cache qu'il emprunte, recopiés tels quels.
create or replace function public.grille_route(x double precision) returns numeric
language sql immutable as $$
  select (round((x * 2000)::numeric) / 2000)::numeric(9,4);
$$;

create table if not exists public.distances_route (
  o_lat      numeric(9,4) not null,
  o_lng      numeric(9,4) not null,
  d_lat      numeric(9,4) not null,
  d_lng      numeric(9,4) not null,
  distance_m int not null check (distance_m > 0 and distance_m <= 1000000),
  cree_le    timestamptz not null default now(),
  primary key (o_lat, o_lng, d_lat, d_lng)
);
create index if not exists distances_route_jour on public.distances_route(cree_le);
alter table public.distances_route enable row level security;
revoke all on public.distances_route from public, anon, authenticated;

create or replace function public.livraison_active() returns boolean
language sql stable security definer set search_path = public as $$
  select coalesce((select p.livraison_latitude is not null and p.livraison_longitude is not null
                     from public.paiement p where p.id = 1), false);
$$;
revoke all on function public.livraison_active() from public;
grant execute on function public.livraison_active() to anon, authenticated;

create or replace function public.devis_livraison(
  latitude double precision, longitude double precision, vehicule text default 'moto')
returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare
  r     public.paiement%rowtype;
  v     text := case when vehicule = 'tricycle' then 'tricycle' else 'moto' end;
  dlat  double precision;
  dlng  double precision;
  a     double precision;
  dist  numeric;
  km    int;
  forf  int;
  prix  int;
  route_m int;
begin
  select * into r from public.paiement where id = 1;
  if not found or r.livraison_latitude is null or r.livraison_longitude is null then
    return null;
  end if;
  if latitude is null or longitude is null
     or latitude not between -90 and 90 or longitude not between -180 and 180
     or (latitude = 0 and longitude = 0) then
    raise exception 'Position de livraison invalide : touchez « Utiliser ma position ».'
      using errcode = 'P0001';
  end if;
  -- (3.70.0) PAR LA ROUTE, quand la fonction serveur « distance-route » l'a
  -- demandée à Google pour ce client (à 50 m près) : le vrai trajet.
  select x.distance_m into route_m from public.distances_route x
   where x.o_lat = public.grille_route(r.livraison_latitude)
     and x.o_lng = public.grille_route(r.livraison_longitude)
     and x.d_lat = public.grille_route(latitude)
     and x.d_lng = public.grille_route(longitude);
  if route_m is not null then
    dist := round(route_m / 1000.0, 3);
  else
    -- Sinon, à vol d'oiseau (formule de haversine, rayon terrestre de
    -- 6 371 km), multipliée par le coefficient de la route ; au mètre près.
    dlat := radians(latitude - r.livraison_latitude);
    dlng := radians(longitude - r.livraison_longitude);
    a := sin(dlat / 2) ^ 2
         + cos(radians(r.livraison_latitude)) * cos(radians(latitude)) * sin(dlng / 2) ^ 2;
    dist := round((2 * 6371 * asin(least(1, sqrt(a))) * r.livraison_coef)::numeric, 3);
  end if;
  -- Le kilomètre ENTAMÉ compte : 10,001 km facturent un kilomètre de plus.
  km := case when dist > r.livraison_rayon_km then ceil(dist - r.livraison_rayon_km)::int else 0 end;
  forf := case when v = 'tricycle' then r.tricycle_forfait else r.moto_forfait end;
  prix := case when v = 'tricycle' then r.tricycle_prix_km else r.moto_prix_km end;
  return jsonb_build_object(
    'vehicule', v,
    'distance_km', round(dist, 1),
    -- (3.70.0) « route » : le trajet réel (Google) ; « vol_oiseau » : estimé.
    'calcul', case when route_m is not null then 'route' else 'vol_oiseau' end,
    'rayon_km', r.livraison_rayon_km,
    'km_factures', km,
    'forfait', forf,
    'prix_km', prix,
    'frais', forf + km * prix,
    'point', jsonb_build_object('latitude', r.livraison_latitude, 'longitude', r.livraison_longitude),
    'destination', jsonb_build_object('latitude', round(latitude::numeric, 6),
                                      'longitude', round(longitude::numeric, 6)));
end $$;
revoke all on function public.devis_livraison(double precision, double precision, text) from public;
grant execute on function public.devis_livraison(double precision, double precision, text) to anon, authenticated;

create or replace function public.part_frais_livreur(cible text, qui uuid) returns numeric
language plpgsql stable security definer set search_path = public as $$
declare
  c          public.commandes%rowtype;
  f          numeric;
  siennes    int;
  confiees   int;
  part       numeric;
  brut_moi   numeric;
  brut_tout  numeric;
begin
  select * into c from public.commandes where id = cible;
  if not found then return 0; end if;
  f := greatest(0, coalesce(c.frais_livraison, 0));
  if f <= 0 then return 0; end if;
  select count(*) filter (where l.livreur_id = qui), count(*) filter (where l.livreur_id is not null)
    into siennes, confiees
    from public.commande_lignes l where l.commande_id = cible and l.etat <> 'annulee';
  if coalesce(siennes, 0) = 0 then
    return case when coalesce(confiees, 0) = 0 then f else 0 end;
  end if;
  if c.livraison is not null then return f; end if;
  if c.parts is not null and exists (select 1 from jsonb_each(c.parts) e(k, v)
                                      where coalesce((v ->> 'frais')::numeric, 0) > 0) then
    select coalesce(sum(coalesce((c.parts -> b.bou ->> 'frais')::numeric, 0)), 0) into part
      from (select distinct l.boutique_id as bou from public.commande_lignes l
             where l.commande_id = cible and l.livreur_id = qui and l.etat <> 'annulee') b;
    return least(f, part);
  end if;
  select coalesce(sum(l.prix * l.quantite) filter (where l.livreur_id = qui), 0),
         coalesce(sum(l.prix * l.quantite), 0)
    into brut_moi, brut_tout
    from public.commande_lignes l where l.commande_id = cible and l.etat <> 'annulee';
  if brut_tout <= 0 then return 0; end if;
  return round(f * brut_moi / brut_tout);
end $$;
revoke all on function public.part_frais_livreur(text, uuid) from public, anon, authenticated;

create or replace function public.gain_livreur(cible text) returns bigint
language plpgsql stable security definer set search_path = public as $$
declare g bigint; p numeric; t int;
begin
  select sum(x.montant)::bigint into g from public.gains_livreurs x
   where x.commande_id = cible and x.livreur_id = auth.uid();
  if g is not null then return g; end if;
  p := public.part_frais_livreur(cible, auth.uid());
  if coalesce(p, 0) <= 0 then return null; end if;
  select coalesce(x.taux_livreur, 80) into t from public.paiement x where x.id = 1;
  return floor(p * coalesce(t, 80) / 100.0)::bigint;
end $$;
revoke all on function public.gain_livreur(text) from public, anon, authenticated;


-- =========================================================
-- BIZZOO 3.59.0 — Le reste se paie par MoMoPay, plus en espèces
--
--   1. BIZZOO enregistre son code MoMoPay (Réglages) ;
--   2. à la porte, le livreur montre ce code et le montant ; le client
--      paie depuis son téléphone et reçoit un SMS avec le numéro de la
--      transaction ; le livreur le saisit — sans lui, pas de remise ;
--   3. plus d'espèces : remettre_course refuse tout autre paiement ;
--   4. BIZZOO retrouve chaque transaction dans son compte MoMoPay et la
--      marque « vérifiée » dans la Caisse. Le livreur n'a rien à rendre.
--
-- À coller dans Supabase → SQL Editor → New query → Run. Relançable.
-- À coller APRÈS livreur-bizzoo-commande.sql.
-- =========================================================

-- LE CODE MOMOPAY DE BIZZOO (3.59.0). Le reste d'une commande se paie à
-- la livraison par MoMoPay, sur le compte marchand de BIZZOO : le livreur
-- montre ce code et le montant, le client paie depuis son téléphone. Un
-- code marchand est fait pour être montré : il peut être lu par tous.
alter table public.paiement add column if not exists momopay_code text not null default '';
alter table public.paiement add column if not exists momopay_nom text not null default '';
do $$
begin
  if not exists (select 1 from pg_constraint where conname = 'paiement_momopay_borne') then
    alter table public.paiement
      add constraint paiement_momopay_borne
      check (length(momopay_code) <= 30 and length(momopay_nom) <= 60);
  end if;
end $$;


-- (3.59.0) Le numéro de la transaction MoMoPay, lu sur le SMS du client :
-- c'est lui que BIZZOO retrouve dans son compte marchand.
alter table public.encaissements add column if not exists transaction_id text not null default '';
-- Les colonnes que les fonctions plus bas lisent.
alter table public.commande_lignes add column if not exists confirme_le timestamptz;
alter table public.commande_lignes add column if not exists livreur_id uuid;
alter table public.commande_lignes add column if not exists recu_le timestamptz;

-- ---------- La fiche d'une course (3.59.0) ----------
-- CE QU'IL FAUT AU LIVREUR, et rien de plus, pour la part d'UNE boutique :
--   où récupérer le colis   — la boutique : nom, adresse, téléphone, position ;
--   où le livrer            — le nom, l'adresse et la note du client ;
--   le numéro du destinataire ;
--   les frais de livraison de cette boutique ;
--   ce que le client a DÉJÀ PAYÉ pour cette part ;
--   ce qu'il reste à récupérer auprès de lui (« a_encaisser »).
-- Ni le prix des articles, ni le prix BIZZOO, ni le total des autres
-- boutiques. Réservée aux fonctions de la base.
-- Emprunté par les fonctions plus bas (3.59.0), recopié tel quel.
-- Emprunté par les fonctions plus bas (3.59.0), recopié tel quel.
create or replace function public.boutique_du_compte() returns text
language sql stable security definer set search_path = public as $$
  select boutique_id from public.profils
   where id = auth.uid() and actif and public.role_courant() is not null;
$$;


create or replace function public.est_compte_enseigne() returns boolean
language sql stable security definer set search_path = public as $$
  select coalesce((
    select p.role in ('administrateur', 'moderateur') and p.boutique_id is null
      from public.profils p
     where p.id = auth.uid() and p.actif), false)
     and public.role_courant() is not null;
$$;



create or replace function public.droit_enseigne(lequel text) returns boolean
language sql stable security definer set search_path = public as $$
  select public.est_compte_enseigne() and coalesce((
    select case lequel
             when 'commandes' then p.peut_commandes
             when 'boutiques' then p.peut_boutiques
             when 'finances'  then p.peut_finances
             when 'produits'  then p.peut_modifier_produits
             else false
           end
      from public.profils p
     where p.id = auth.uid() and p.actif), false);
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


create or replace function public.est_livreur() returns boolean
language sql stable security definer set search_path = public as $$
  select coalesce(public.role_courant() = 'livreur', false);
$$;


create or replace function public.les_superadmins() returns uuid[]
language sql stable security definer set search_path = public as $$
  select coalesce(array_agg(p.id), '{}'::uuid[])
    from public.profils p
   where p.actif and p.role = 'superadministrateur';
$$;

revoke all on function public.equipe_de(text)            from public, anon, authenticated;
revoke all on function public.enseigne_des_commandes()   from public, anon, authenticated;
revoke all on function public.les_superadmins()          from public, anon, authenticated;

create or replace function public.montant_lisible(n numeric, devise text default 'FCFA')
returns text
language sql immutable set search_path = public as $$
  select replace(to_char(coalesce(n, 0), 'FM999,999,999,990'), ',', ' ') || ' ' || coalesce(nullif(devise, ''), 'FCFA');
$$;
revoke all on function public.montant_lisible(numeric, text) from public, anon, authenticated;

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
revoke all on function public.notifier(uuid[], text, text, text, text, text, text, boolean)
  from public, anon, authenticated;

create or replace function public.restes_par_boutique(cible text)
returns table (boutique_id text, a_encaisser bigint)
language plpgsql stable security definer set search_path = public as $$
declare lp jsonb;
begin
  select c.parts into lp from public.commandes c where c.id = cible;
  -- UNE COMMANDE D'AVANT LES CONDITIONS PAR BOUTIQUE (« parts » vide) :
  -- l'ancienne règle, celle d'un acompte unique réparti au prorata.
  if lp is null then
    return query
  with commande as (
    select c.total::numeric as total,
           greatest(0, coalesce(c.frais_livraison, 0))::numeric as frais,
           coalesce(c.verse, c.acompte, c.total)::numeric as deja
      from public.commandes c
     where c.id = cible
  ), parts as (
    select l.boutique_id as boutique,
           sum(l.prix * l.quantite)::numeric as brut,
           coalesce(sum(l.prix * l.quantite) filter (where l.etat <> 'annulee'), 0)::numeric as servi
      from public.commande_lignes l
     where l.commande_id = cible
     group by l.boutique_id
  ), reste as (
    -- Ce que vaut ce qui sera livré, remise déduite au prorata, moins ce
    -- qui est déjà versé.
    -- LES FRAIS DE LIVRAISON ne se réduisent pas au prorata : tant qu'il
    -- reste quelque chose à livrer, la course a lieu et coûte son prix.
    -- Tout annulé, il n'y a pas de course, donc pas de frais.
    select greatest(0, coalesce(round((c.total - c.frais) * sum(p.servi) / nullif(sum(p.brut), 0)), 0)
                       + case when sum(p.servi) > 0 then c.frais else 0 end
                       - c.deja) as du,
           sum(p.servi) as servi
      from commande c, parts p
     group by c.total, c.frais, c.deja
  ), repartie as (
    select p.boutique,
           coalesce(floor(r.du * p.servi / nullif(r.servi, 0)), 0) as part,
           row_number() over (order by p.servi desc, p.boutique) as rang,
           r.du
      from parts p, reste r
  )
  select x.boutique,
         (x.part + case when x.rang = 1 then x.du - sum(x.part) over () else 0 end)::bigint
    from repartie x;
    return;
  end if;
  -- (3.59.0) CHAQUE BOUTIQUE ENCAISSE SA PART, moins SON acompte : ce
  -- que valent ses articles servis, remise déduite au prorata, plus ses
  -- frais tant qu'il y a quelque chose à livrer.
  --
  -- CE QUE LE CLIENT A VERSÉ N'EST JAMAIS PERDU POUR LUI. Chaque boutique
  -- déduit d'abord son propre acompte ; ce qui a été versé en plus — un
  -- surplus, ou l'acompte d'une part annulée — diminue les autres parts
  -- au prorata, l'arrondi à la plus grosse.
  return query
    with commande as (
      select greatest(0, coalesce(c.remise, 0))::numeric as remise,
             -- (3.64.0) Au kilomètre, les frais de livraison se paient en ligne
             -- avec l'acompte, hors des parts des boutiques : ce versement-là
             -- n'allège le reste d'aucune d'elles.
             greatest(0, coalesce(c.verse, c.acompte, c.total)
                         - case when c.livraison is not null
                                then coalesce(c.frais_livraison, 0) else 0 end)::numeric as paye
        from public.commandes c where c.id = cible
    ), lignes as (
      select l.boutique_id as bou,
             sum(l.prix * l.quantite)::numeric as brut,
             coalesce(sum(l.prix * l.quantite) filter (where l.etat <> 'annulee'), 0)::numeric as servi
        from public.commande_lignes l
       where l.commande_id = cible
       group by l.boutique_id
    ), tout as (
      select sum(x.brut) as s from lignes x
    ), brutes as (
      select x.bou,
             greatest(0, round(x.servi - k.remise * x.servi / nullif(t.s, 0))
                         + case when x.servi > 0 then coalesce((lp -> x.bou ->> 'frais')::numeric, 0) else 0 end) as du
        from lignes x, tout t, commande k
    ), propres as (
      select b.bou, b.du,
             least(b.du, coalesce((lp -> b.bou ->> 'acompte')::numeric, 0)) as sien
        from brutes b
    ), credit as (
      select greatest(0, k.paye - coalesce(sum(p.sien), 0)) as reste_credit,
             coalesce(sum(p.du - p.sien), 0) as a_couvrir
        from propres p, commande k
       group by k.paye
    ), allege as (
      select p.bou, p.du - p.sien as du,
             case when c.a_couvrir > 0
                  then floor(least(c.reste_credit, c.a_couvrir) * (p.du - p.sien) / c.a_couvrir)
                  else 0 end as moins,
             least(c.reste_credit, c.a_couvrir) as credit,
             row_number() over (order by p.du - p.sien desc, p.bou) as rang
        from propres p, credit c
    )
    select a.bou,
           greatest(0, a.du - a.moins
                       - case when a.rang = 1 then a.credit - sum(a.moins) over () else 0 end)::bigint
      from allege a;
end $$;
revoke all on function public.restes_par_boutique(text) from public, anon, authenticated;

create or replace function public.tient_la_caisse(cible text) returns boolean
language sql stable security definer set search_path = public as $$
  select public.est_super()
      or public.droit_enseigne('commandes')
      or public.droit_enseigne('finances')
      or (public.est_admin() and cible is not null
          and cible = public.boutique_du_compte());
$$;
revoke all on function public.tient_la_caisse(text) from public, anon, authenticated;
grant execute on function public.tient_la_caisse(text) to authenticated;


-- (3.70.0) Lue par « fiche_course » / « faire_livrer » plus bas.
alter table public.commandes add column if not exists lieu_retrait text not null default '';

create or replace function public.fiche_course(commande text, boutique text)
returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare
  c   public.commandes%rowtype;
  b   public.boutiques%rowtype;
  pos record;
  brut numeric;
  tout numeric;
  part numeric;
  frais numeric;
  reste numeric;
  col  jsonb;   -- (4.13.0) un colis à faire porter, et non une commande
begin
  select * into c from public.commandes where id = commande;
  if not found then return null; end if;
  col := case when to_jsonb(c) ->> 'genre_commande' = 'colis' then to_jsonb(c) -> 'colis_fiche' end;
  select * into b from public.boutiques where id = boutique;
  select sum(l.prix * l.quantite) filter (where l.boutique_id = boutique),
         sum(l.prix * l.quantite)
    into brut, tout
    from public.commande_lignes l where l.commande_id = commande;
  select coalesce(r.a_encaisser, 0) into reste
    from public.restes_par_boutique(commande) r where r.boutique_id = boutique;
  if c.livraison is not null then
    -- (3.64.0) AU KILOMÈTRE, un seul livreur porte toute la commande : ses
    -- frais sont ceux de la commande entière.
    part  := (c.parts -> boutique ->> 'du')::numeric;
    frais := coalesce(c.frais_livraison, 0);
  elsif c.parts is not null and c.parts ? boutique then
    part  := (c.parts -> boutique ->> 'du')::numeric;
    frais := (c.parts -> boutique ->> 'frais')::numeric;
  else
    -- Une commande d'avant les conditions par boutique : sa part au
    -- prorata, frais compris.
    part  := round(c.total * coalesce(brut, 0) / nullif(tout, 0));
    frais := case when coalesce(brut, 0) = coalesce(tout, 0) then coalesce(c.frais_livraison, 0)
                  else round(coalesce(c.frais_livraison, 0) * coalesce(brut, 0) / nullif(tout, 0)) end;
  end if;
  -- (4.13.0) Un colis : rien à payer que la course, et elle l'est en entier.
  if col is not null then part := coalesce(c.total, 0); end if;
  return jsonb_build_object(
    'numero', c.numero,
    -- (4.13.0) Ce qu'il y a à porter, tel que le client l'a décrit.
    'colis', case when col is not null
                  then jsonb_build_object('description', coalesce(col ->> 'description', '')) end,
    -- (3.70.0) Où récupérer la commande, tel que l'équipe l'a saisi
    -- (« Faire livrer ») ; vide pour une commande de l'application.
    -- (4.13.0) Un colis : son lieu est dans « retrait », plus bas, pas ici.
    'lieu_retrait', case when col is not null then '' else coalesce(c.lieu_retrait, '') end,
    -- (4.13.0) Un colis se récupère chez qui le client a dit, pas en boutique.
    'retrait', case when col is not null then jsonb_build_object(
      'boutique', coalesce(nullif(col -> 'retrait' ->> 'nom', ''), 'Expéditeur'),
      'adresse', coalesce(col -> 'retrait' ->> 'adresse', ''),
      'tel', coalesce(col -> 'retrait' ->> 'tel', ''),
      'indicatif', coalesce(nullif(col -> 'retrait' ->> 'indicatif', ''), '229'),
      'whatsapp', coalesce(col -> 'retrait' ->> 'tel', ''),
      'latitude', col -> 'retrait' -> 'latitude', 'longitude', col -> 'retrait' -> 'longitude',
      'vendeurs', '[]'::jsonb)
    else jsonb_build_object(
      'boutique', coalesce(b.nom, ''), 'adresse', coalesce(b.adresse, ''),
      'tel', coalesce(nullif(b.tel, ''), b.whatsapp, ''), 'indicatif', coalesce(nullif(b.indicatif, ''), '229'),
      -- (3.70.0) Pour « Écrire à la boutique sur WhatsApp ».
      'whatsapp', coalesce(nullif(b.whatsapp, ''), b.tel, ''),
      'latitude', b.latitude, 'longitude', b.longitude,
      -- (3.78.0) Boutique à vendeurs multiples : chaque vendeur chez qui
      -- récupérer, avec SON lieu, son numéro et ses articles.
      'vendeurs', public.vendeurs_retrait(commande, boutique),
      -- (4.16.1) Des articles sans vendeur : il faut AUSSI passer à la boutique.
      'aussi_boutique', exists (select 1 from public.commande_lignes l
        where l.commande_id = commande and l.boutique_id = boutique and l.etat <> 'annulee'
          and to_jsonb(l) ->> 'vendeur_id' is null)) end,
    'livraison', jsonb_build_object(
      -- (4.13.0) Un colis va à son destinataire, qui n'est pas forcément
      -- celui qui a payé la course.
      'nom', coalesce(nullif(col -> 'destinataire' ->> 'nom', ''), c.client_nom, ''),
      'adresse', coalesce(nullif(col -> 'destinataire' ->> 'adresse', ''), c.client_adresse, ''),
      'note', coalesce(c.note, ''),
      'tel', coalesce(nullif(col -> 'destinataire' ->> 'tel', ''), c.client_tel, ''),
      'indicatif', coalesce(nullif(col -> 'destinataire' ->> 'indicatif', ''), nullif(c.client_indicatif, ''), '229'),
      -- (3.64.0) Le point exact où livrer, quand le client l'a donné.
      'latitude', c.livraison -> 'destination' -> 'latitude',
      'longitude', c.livraison -> 'destination' -> 'longitude'),
    'devise', coalesce(c.devise, 'FCFA'),
    'frais', coalesce(frais, 0),
    -- (3.64.0) Le véhicule, la distance, et ce que le livreur y gagne.
    'trajet', case when c.livraison is null then null
                   else jsonb_build_object('vehicule', c.livraison ->> 'vehicule',
                                           'distance_km', c.livraison -> 'distance_km',
                                           -- (3.74.0) La tournée : l'ordre des boutiques,
                                           -- et de quoi se composent les frais.
                                           'tournee', c.livraison -> 'tournee',
                                           'forfait', c.livraison -> 'forfait',
                                           'km_factures', c.livraison -> 'km_factures',
                                           'prix_km', c.livraison -> 'prix_km',
                                           'supplements', c.livraison -> 'supplements',
                                           'nb_boutiques', c.livraison -> 'nb_boutiques') end,
    -- (3.66.0) Au kilomètre ou à l'ancien tarif : sa part des frais.
    'gain', public.gain_livreur(c.id),
    'deja_paye', greatest(0, coalesce(part, 0) - coalesce(reste, 0)),
    'a_encaisser', coalesce(reste, 0),
    -- Ce que le livreur a déclaré en remettant le colis (3.59.0).
    'encaisse', (select jsonb_build_object('montant', x.montant, 'mode', x.mode,
                         'encaisse_le', x.encaisse_le, 'remis_le', x.remis_le,
                         'transaction', x.transaction_id)
                   from public.encaissements x
                  where x.commande_id = commande and x.boutique_id = boutique),
    -- Le code MoMoPay de BIZZOO, à montrer au client (3.59.0).
    'momopay', (select jsonb_build_object('code', p.momopay_code, 'nom', p.momopay_nom)
                  from public.paiement p where p.id = 1));
end $$;
revoke all on function public.fiche_course(text, text) from public, anon, authenticated;

-- « Je l'ai remise » (3.59.0) : PLUS D'ESPÈCES. Le reste se paie par
-- MoMoPay, sur le compte marchand de BIZZOO : le livreur montre le code et
-- le montant, le client paie depuis son téléphone et reçoit un SMS avec le
-- numéro de la transaction. Le livreur le saisit ici (« motif ») : sans
-- lui, le colis ne se remet pas. Le montant est celui qui était dû, au
-- franc près. BIZZOO vérifie ensuite chaque transaction dans son compte
-- MoMoPay (« Caisse ») ; d'ici là, le paiement est « à vérifier ».
create or replace function public.remettre_course(
  commande text, boutique text, montant bigint, mode text, motif text default '')
returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  moi      uuid := auth.uid();
  combien  int;
  du       bigint;
  trans    text := upper(left(regexp_replace(coalesce(motif, ''), '[^A-Za-z0-9.-]', '', 'g'), 40));
  c        record;
  porteur  text;
begin
  if moi is null or not public.est_livreur() then
    raise exception 'Cette course ne vous est pas confiée';
  end if;
  if not exists (select 1 from public.commande_lignes l
                  where l.commande_id = commande and l.boutique_id = boutique
                    and l.livreur_id = moi and l.etat = 'en_livraison') then
    raise exception 'Rien à remettre ici : cette course n''en est pas là.';
  end if;
  select c0.numero, c0.client_id, coalesce(nullif(c0.devise, ''), 'FCFA') as devise
    into c from public.commandes c0 where c0.id = commande;
  select coalesce(r.a_encaisser, 0) into du
    from public.restes_par_boutique(commande) r where r.boutique_id = boutique;
  du := coalesce(du, 0);

  if du > 0 then
    if coalesce(mode, '') <> 'mobile_money' then
      raise exception 'Plus d''espèces : le client paie % par MoMoPay. Mettez l''application à jour.',
        public.montant_lisible(du, c.devise) using errcode = 'P0001';
    end if;
    if coalesce(montant, 0) <> du then
      raise exception 'Le client doit payer exactement % par MoMoPay.',
        public.montant_lisible(du, c.devise) using errcode = 'P0001';
    end if;
    if length(trans) < 4 then
      raise exception 'Saisissez le numéro de la transaction MoMoPay, lu sur le SMS du client.'
        using errcode = 'P0001';
    end if;
    if exists (select 1 from public.encaissements x
                where x.mode = 'mobile_money' and x.transaction_id = trans) then
      raise exception 'Cette transaction MoMoPay a déjà servi pour une autre commande : vérifiez le SMS du client.'
        using errcode = 'P0001';
    end if;
  end if;

  perform set_config('bizzoo.livraison', 'oui', true);
  update public.commande_lignes l
     set etat = 'remise',
         recu_le = coalesce(l.recu_le, now())
   where l.commande_id = commande
     and l.boutique_id = boutique
     and l.livreur_id = moi
     and l.etat = 'en_livraison';
  get diagnostics combien = row_count;
  perform set_config('bizzoo.livraison', '', true);

  if du = 0 then
    -- Rien n'était dû : la part est soldée, rien à vérifier.
    insert into public.encaissements (commande_id, boutique_id, livreur_id, du, montant, mode, remis_le)
    values (commande, boutique, moi, 0, 0, 'aucun', now())
    on conflict (commande_id, boutique_id) do nothing;
    return jsonb_build_object('lignes', combien, 'du', 0, 'montant', 0, 'mode', 'aucun');
  end if;

  -- Payé par MoMoPay : « remis_le » reste vide tant que BIZZOO n'a pas
  -- retrouvé la transaction dans son compte.
  insert into public.encaissements (commande_id, boutique_id, livreur_id, du, montant, mode, motif, transaction_id)
  values (commande, boutique, moi, du, du, 'mobile_money', 'MoMoPay — transaction ' || trans, trans)
  on conflict (commande_id, boutique_id) do nothing;

  select coalesce(nullif(p.nom, ''), 'votre livreur') into porteur from public.profils p where p.id = moi;
  if c.client_id is not null then
    perform public.notifier(array[c.client_id], 'reste_encaisse',
      'Reste payé : ' || public.montant_lisible(du, c.devise),
      'Commande ' || coalesce(c.numero, '') ||
        coalesce(' — ' || nullif((select b.nom from public.boutiques b where b.id = boutique), ''), '') || '.' ||
        E'\nPayé par MoMoPay (transaction ' || trans || '), remis par ' || porteur || '.' ||
        E'\nSi ce n''est pas exact, signalez-le depuis votre commande.',
      '#/commande/' || commande, commande, boutique, true);
  end if;
  perform public.notifier(public.equipe_de(boutique) || public.enseigne_des_commandes() || public.les_superadmins(),
    'reste_encaisse',
    'MoMoPay à vérifier : ' || public.montant_lisible(du, c.devise),
    'Commande ' || coalesce(c.numero, '') || ' — transaction ' || trans || ', remise par ' || porteur || '.' ||
      E'\nÀ retrouver dans le compte MoMoPay de BIZZOO.',
    '#/caisse', commande, boutique, true);

  return jsonb_build_object('lignes', combien, 'du', du, 'montant', du, 'mode', 'mobile_money',
    'transaction', trans);
end $$;
revoke all on function public.remettre_course(text, text, bigint, text, text) from public, anon;
grant execute on function public.remettre_course(text, text, bigint, text, text) to authenticated;

-- « Argent reçu du livreur » : une ou plusieurs lignes à la fois. Le
-- livreur est prévenu de ce que la boutique a bien reçu de lui.
create or replace function public.marquer_remis(ids bigint[])
returns int
language plpgsql security definer set search_path = public as $$
declare
  faits jsonb;
  r     record;
begin
  if auth.uid() is null then raise exception 'Connectez-vous'; end if;
  with marques as (
    update public.encaissements x
       set remis_le = now(), remis_par = auth.uid()
     where x.id = any(ids) and x.remis_le is null and x.montant > 0
       and public.tient_la_caisse(x.boutique_id)
       -- (3.59.0) Un paiement MoMoPay arrive sur le compte de BIZZOO :
       -- BIZZOO seul peut dire l'y avoir trouvé.
       and (x.mode <> 'mobile_money' or public.est_super()
            or public.droit_enseigne('finances') or public.droit_enseigne('commandes'))
    returning x.livreur_id, x.boutique_id, x.montant, x.commande_id, x.mode
  )
  select coalesce(jsonb_agg(jsonb_build_object(
           'livreur', m.livreur_id, 'boutique', m.boutique_id, 'montant', m.montant, 'mode', m.mode,
           'devise', (select coalesce(nullif(c.devise, ''), 'FCFA') from public.commandes c
                       where c.id = m.commande_id))), '[]'::jsonb)
    into faits from marques m;
  if jsonb_array_length(faits) = 0 then
    raise exception 'Rien à marquer : ces encaissements sont déjà rendus, ou ne sont pas de votre boutique.'
      using errcode = 'P0001';
  end if;
  for r in select (f ->> 'livreur')::uuid as livreur, f ->> 'boutique' as boutique,
                  sum((f ->> 'montant')::bigint) as total, min(f ->> 'devise') as devise, count(*) as nb
             from jsonb_array_elements(faits) f
            where f ->> 'livreur' is not null
              -- MoMoPay : le livreur n'avait rien en main, rien à lui dire.
              and f ->> 'mode' <> 'mobile_money'
            group by 1, 2 loop
    perform public.notifier(array[r.livreur], 'caisse_remise',
      'Argent bien reçu : ' || public.montant_lisible(r.total, r.devise),
      coalesce((select b.nom from public.boutiques b where b.id = r.boutique), 'La boutique') ||
        ' a bien reçu de vous ' || public.montant_lisible(r.total, r.devise) ||
        ' (' || r.nb || ' course' || case when r.nb > 1 then 's' else '' end || ').',
      '#/livraisons', null, r.boutique, false);
  end loop;
  return jsonb_array_length(faits);
end $$;
revoke all on function public.marquer_remis(bigint[]) from public, anon;
grant execute on function public.marquer_remis(bigint[]) to authenticated;

-- Ce que le livreur a encaissé et n'a pas encore rendu, boutique par
-- boutique : il sait à qui il doit quoi.
create or replace function public.ma_caisse()
returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare moi uuid := auth.uid();
begin
  if moi is null or not public.est_livreur() then return null; end if;
  return jsonb_build_object(
    -- (3.59.0) Un paiement MoMoPay n'est jamais passé par ses mains.
    'a_remettre', coalesce((select sum(x.montant) from public.encaissements x
                             where x.livreur_id = moi and x.remis_le is null
                               and x.mode <> 'mobile_money'), 0),
    'courses', (select count(*) from public.encaissements x
                 where x.livreur_id = moi and x.remis_le is null and x.montant > 0
                   and x.mode <> 'mobile_money'),
    'boutiques', coalesce((
      select jsonb_agg(jsonb_build_object('boutique', coalesce(b.nom, ''), 'montant', t.total) order by b.nom)
        from (select x.boutique_id, sum(x.montant) as total from public.encaissements x
               where x.livreur_id = moi and x.remis_le is null and x.montant > 0
                 and x.mode <> 'mobile_money'
               group by x.boutique_id) t
        left join public.boutiques b on b.id = t.boutique_id), '[]'::jsonb));
end $$;
revoke all on function public.ma_caisse() from public, anon;
grant execute on function public.ma_caisse() to authenticated;

-- ---------- Le cycle de la ligne ----------
-- Préparée, confiée, en route, remise, confirmée, annulée. Un
-- déclencheur par LIGNE, mais l'index unique n'en laisse passer qu'une
-- par boutique et par cran.
create or replace function public.notifier_ligne() returns trigger
language plpgsql security definer set search_path = public as $$
declare
  cmd      record;
  numero   text;
  client   uuid;
  equipe   uuid[];
  enseigne uuid[];
  fiche    jsonb;
  porteur  record;
begin
  -- (4.13.0) « genre » : un colis à faire porter ne se « prépare » pas.
  select c.numero, c.client_id, to_jsonb(c) ->> 'genre_commande' as genre into cmd
    from public.commandes c where c.id = new.commande_id;
  numero   := coalesce(cmd.numero, '');
  client   := cmd.client_id;
  equipe   := public.equipe_de(new.boutique_id);
  enseigne := public.enseigne_des_commandes();

  -- ---- Une course confiée, ou reprise ----
  if new.livreur_id is distinct from old.livreur_id then
    -- Le livreur qui a pris la course lui-même (« Commande reçue »)
    -- connaît déjà sa fiche : l'alerte n'est que pour une course que la
    -- boutique lui CONFIE.
    if new.livreur_id is not null
       and coalesce(current_setting('bizzoo.prise', true), '') <> 'oui' then
      -- (3.59.0) L'ALERTE DIT TOUT CE QU'IL FAUT POUR PARTIR : où prendre
      -- le colis, où le livrer, le numéro du destinataire, les frais, ce
      -- qui est déjà payé, et ce qu'il reste à récupérer. Les montants de
      -- CETTE boutique seulement ; pas le prix des articles.
      fiche := public.fiche_course(new.commande_id, new.boutique_id);
      perform public.notifier(array[new.livreur_id], 'course_confiee',
        'Nouvelle course — ' || numero,
        -- (4.16.1) Boutique multivendeur : chez le VENDEUR, pas à la boutique.
        coalesce((
          select string_agg('Récupérer : ' || (v ->> 'nom') || ' (' || (fiche -> 'retrait' ->> 'boutique') || ')' ||
                   coalesce(nullif(' — ' || (v ->> 'adresse'), ' — '), '') ||
                   coalesce(' — Tél. vendeur : +' || coalesce(nullif(v ->> 'indicatif', ''), '229') || ' ' ||
                            nullif(v ->> 'tel', ''), '') || E'\n', '' order by o)
            from jsonb_array_elements(coalesce(fiche -> 'retrait' -> 'vendeurs', '[]'::jsonb)) with ordinality x(v, o)), '') ||
        case when coalesce(fiche -> 'retrait' -> 'vendeurs', '[]'::jsonb) = '[]'::jsonb
               or coalesce((fiche -> 'retrait' ->> 'aussi_boutique')::boolean, false) then
        'Récupérer : ' || (fiche -> 'retrait' ->> 'boutique') ||
          coalesce(nullif(' — ' || (fiche -> 'retrait' ->> 'adresse'), ' — '), '') ||
          -- (3.70.0) Le numéro de la boutique, pour l'appeler s'il se perd.
          coalesce(' — Tél. boutique : +' || coalesce(nullif(fiche -> 'retrait' ->> 'indicatif', ''), '229') || ' ' ||
                   nullif(fiche -> 'retrait' ->> 'tel', ''), '') || E'\n' else '' end ||
        -- (3.70.0) Ce que l'équipe a précisé en saisissant la commande.
        coalesce('Où récupérer : ' || nullif(fiche ->> 'lieu_retrait', '') || E'\n', '') ||
        'Livrer à : ' || coalesce(nullif(fiche -> 'livraison' ->> 'nom', ''), 'le client') ||
          coalesce(nullif(' — ' || (fiche -> 'livraison' ->> 'adresse'), ' — '), ' (adresse à demander)') || E'\n' ||
        'Destinataire : +' || (fiche -> 'livraison' ->> 'indicatif') || ' ' || (fiche -> 'livraison' ->> 'tel') || E'\n' ||
        'Frais de livraison : ' || public.montant_lisible((fiche ->> 'frais')::numeric, fiche ->> 'devise') || E'\n' ||
        'Déjà payé : ' || public.montant_lisible((fiche ->> 'deja_paye')::numeric, fiche ->> 'devise') || E'\n' ||
        case when (fiche ->> 'a_encaisser')::numeric > 0
             then 'Reste à payer par MoMoPay : ' || public.montant_lisible((fiche ->> 'a_encaisser')::numeric, fiche ->> 'devise') ||
                  ' (pas d''espèces)'
             else 'Rien à récupérer : tout est payé.' end || E'\n' ||
        'Touchez « Commande reçue » pour accepter la course.',
        '#/livraisons', new.commande_id, new.boutique_id, true);
    end if;
    if coalesce(current_setting('bizzoo.refus', true), '') <> 'oui' then
    perform public.notifier(enseigne, 'course_confiee',
      'Course confiée à un livreur',
      'Commande ' || numero || '.',
      '#/commandes/' || new.commande_id, new.commande_id, new.boutique_id, true);
    end if;
  end if;

  -- ---- « Reçu » : le livreur a accepté (3.59.0) ----
  -- LE CLIENT REÇOIT LE NOM ET LE NUMÉRO DE SON LIVREUR, pour le joindre
  -- si besoin. La boutique apprend que sa course est acceptée.
  if new.recu_le is not null and old.recu_le is null and new.livreur_id is not null then
    select coalesce(nullif(p.nom, ''), 'Votre livreur') as nom, coalesce(p.tel, '') as tel
      into porteur from public.profils p where p.id = new.livreur_id;
    if client is not null then
      -- Une commande prise d'un coup (« Commande reçue ») : UNE nouvelle
      -- pour toute la commande — toutes ses boutiques en livraison
      -- groupée —, pas une par boutique.
      perform public.notifier(array[client], 'course_acceptee',
        'Votre livreur : ' || porteur.nom,
        porteur.nom || ' livre votre commande ' || numero ||
          coalesce(' (' || nullif(
            case when coalesce(current_setting('bizzoo.prise', true), '') = 'oui'
                 then (select string_agg(distinct b.nom, ', ') from public.commande_lignes l2
                         join public.boutiques b on b.id = l2.boutique_id
                        where l2.commande_id = new.commande_id and l2.etat <> 'annulee')
                 else (select b.nom from public.boutiques b where b.id = new.boutique_id) end,
            '') || ')', '') || '.' ||
          case when porteur.tel <> ''
               then E'\nSon numéro : +' || coalesce(nullif((select b.indicatif from public.boutiques b where b.id = new.boutique_id), ''), '229') ||
                    ' ' || porteur.tel || ' — appelez-le si besoin.'
               else '' end,
        '#/commande/' || new.commande_id, new.commande_id,
        case when coalesce(current_setting('bizzoo.prise', true), '') = 'oui' then null
             else new.boutique_id end, true);
    end if;
    perform public.notifier(equipe, 'course_acceptee',
      'Course acceptée par ' || porteur.nom,
      'Commande ' || numero || ' — le livreur a accepté la course.',
      '#/commandes/' || new.commande_id, new.commande_id, new.boutique_id, true);
    -- (3.66.0) BIZZOO AUSSI L'ENTEND : ses administrateurs qui suivent les
    -- commandes et les superadministrateurs — une sonnerie par prise, pas
    -- une par boutique quand le livreur prend toute la commande d'un coup.
    perform public.notifier(enseigne || public.les_superadmins(), 'course_acceptee',
      'Course prise par ' || porteur.nom,
      'Commande ' || numero || ' — ' || porteur.nom || ' a pris la course.',
      '#/commandes/' || new.commande_id, new.commande_id,
      case when coalesce(current_setting('bizzoo.prise', true), '') = 'oui' then null
           else new.boutique_id end, true);
  end if;

  -- ---- L'accusé de réception du client ----
  -- C'est la boutique qui l'attend : elle a remis, elle veut savoir que
  -- c'est bien arrivé.
  if new.confirme_le is not null and old.confirme_le is null then
    perform public.notifier(equipe, 'reception_confirmee',
      'Le client a confirmé la réception',
      'Commande ' || numero || ' — le client déclare avoir tout reçu.',
      '#/commandes/' || new.commande_id, new.commande_id, new.boutique_id, true);
    perform public.notifier(enseigne, 'reception_confirmee',
      'Réception confirmée',
      'Commande ' || numero || '.',
      '#/commandes/' || new.commande_id, new.commande_id, new.boutique_id, true);
  end if;

  if new.etat is not distinct from old.etat then return new; end if;

  -- ---- Les crans du colis ----
  if new.etat = 'preparee' and client is not null and coalesce(cmd.genre, '') <> 'colis' then
    perform public.notifier(array[client], 'commande_preparee',
      'Votre colis est prêt',
      'Commande ' || numero || ' — il part bientôt.',
      '#/commande/' || new.commande_id, new.commande_id, new.boutique_id, true);
  end if;

  if new.etat = 'en_livraison' then
    if client is not null then
      perform public.notifier(array[client], 'commande_en_livraison',
        'Votre colis est en route',
        'Commande ' || numero || ' — tenez votre téléphone à portée.',
        '#/commande/' || new.commande_id, new.commande_id, new.boutique_id, true);
    end if;
    perform public.notifier(equipe, 'commande_en_livraison',
      'Colis parti',
      'Commande ' || numero || ' est en livraison.',
      '#/commandes/' || new.commande_id, new.commande_id, new.boutique_id, true);
  end if;

  if new.etat = 'remise' then
    if client is not null then
      perform public.notifier(array[client], 'commande_remise',
        'Votre colis est livré',
        'Commande ' || numero || ' — confirmez que vous avez bien reçu.',
        '#/commande/' || new.commande_id, new.commande_id, new.boutique_id, true);
    end if;
    perform public.notifier(equipe, 'commande_remise',
      'Colis remis',
      'Commande ' || numero || ' — en attente de la confirmation du client.',
      '#/commandes/' || new.commande_id, new.commande_id, new.boutique_id, true);
  end if;

  -- ---- Un incident : le superadministrateur, lui, veut le savoir ----
  if new.etat = 'annulee' then
    if client is not null then
      perform public.notifier(array[client], 'commande_annulee',
        'Une partie de votre commande est annulée',
        'Commande ' || numero || ' — ouvrez-la pour le détail.',
        '#/commande/' || new.commande_id, new.commande_id, new.boutique_id, true);
    end if;
    perform public.notifier(enseigne || public.les_superadmins(), 'commande_annulee',
      'Commande annulée',
      'Commande ' || numero || '.',
      '#/commandes/' || new.commande_id, new.commande_id, new.boutique_id, true);
  end if;

  return new;
end $$;

-- ---------- Le livreur avance sa course ----------
-- DEUX ÉTAPES, ET PAS D'AUTRES : « je l'ai prise » et « je l'ai
-- remise ». Préparer reste à la boutique ; annuler aussi.
--
-- Et seulement SES lignes. Un livreur qui pourrait avancer celles d'un
-- collègue déclarerait remises des commandes qu'il n'a jamais portées.
create or replace function public.avancer_livraison(
  commande text, boutique text, vers text)
returns int
language plpgsql security definer set search_path = public as $$
declare
  moi     uuid := auth.uid();
  combien int;
  depuis  text;
begin
  if moi is null or not public.est_livreur() then
    raise exception 'Cette course ne vous est pas confiée';
  end if;
  if vers not in ('en_livraison', 'remise') then
    raise exception 'Un livreur prend une course, ou la remet.';
  end if;
  -- On n'avance que dans le bon sens : « remise » ne se pose qu'après
  -- « en livraison ». Sans cela, une course se déclarerait remise sans
  -- jamais avoir été prise.
  depuis := case when vers = 'en_livraison' then 'preparee' else 'en_livraison' end;

  -- (3.59.0) PAS DE REMISE SANS LE RESTE PAYÉ PAR MOMOPAY. Ce chemin
  -- d'avant (« Je l'ai remise » sans rien déclarer) ne passe plus quand
  -- le client doit encore quelque chose : c'est remettre_course, avec le
  -- numéro de la transaction, qui remet le colis.
  if vers = 'remise'
     and coalesce((select r.a_encaisser from public.restes_par_boutique(commande) r
                    where r.boutique_id = boutique), 0) > 0
     and not exists (select 1 from public.encaissements x
                      where x.commande_id = commande and x.boutique_id = boutique
                        and x.mode = 'mobile_money') then
    raise exception 'Le client doit d''abord payer le reste par MoMoPay : touchez « Remettre le colis » et saisissez le numéro de la transaction.'
      using errcode = 'P0001';
  end if;

  -- Prendre la course sans avoir touché « Reçu » vaut acceptation.
  perform set_config('bizzoo.livraison', 'oui', true);
  update public.commande_lignes l
     set etat = vers,
         recu_le = coalesce(l.recu_le, now())
   where l.commande_id = commande
     and l.boutique_id = boutique
     and l.livreur_id = moi
     and l.etat = depuis;
  -- Le compte AVANT de rendre le drapeau : « row_count » parle de la
  -- dernière instruction, et ce serait alors celle-là.
  get diagnostics combien = row_count;
  perform set_config('bizzoo.livraison', '', true);

  if combien = 0 then
    raise exception 'Rien à avancer ici : cette course n''en est pas là.';
  end if;
  return combien;
end $$;
revoke all on function public.avancer_livraison(text, text, text) from public, anon;
grant execute on function public.avancer_livraison(text, text, text) to authenticated;
