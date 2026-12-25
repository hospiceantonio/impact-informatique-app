-- =========================================================
-- BIZZOO 4.13.0 — Livraison de colis
--
--   Un client connecté fait récupérer un colis à une adresse et le fait
--   livrer à une autre par un livreur de BIZZOO. Il paie la course par
--   Mobile Money avant le départ, au tarif au kilomètre des commandes.
--
--   1. La demande est une commande d'un genre à part (« colis »), créée
--      par « creer_colis » ; son prix vient de « devis_colis ».
--   2. Payée, elle est « prête » d'elle-même et part aux livreurs.
--   3. La fiche du livreur dit où récupérer et à qui livrer.
--
-- À coller dans Supabase → SQL Editor → New query → Run. Relançable.
-- =========================================================

-- Des colonnes que ce fichier lit, posées bien avant lui : rien ne change
-- sur une base à jour.
alter table public.produits add column if not exists sur_commande boolean not null default false;
alter table public.produits add column if not exists masque boolean not null default false;
alter table public.commande_lignes add column if not exists confirme_le timestamptz;
alter table public.commande_lignes add column if not exists livreur_id uuid;
alter table public.commande_lignes add column if not exists recu_le timestamptz;
alter table public.commandes add column if not exists lieu_retrait text not null default '';

-- (4.1.0) Empruntées plus bas, recopiées telles quelles.
create or replace function public.alerter_securite(
  le_genre text, la_cle text, le_titre text, le_detail text)
returns boolean
language plpgsql security definer set search_path = public as $$
begin
  if exists (select 1 from public.alertes_securite a
              where a.genre = le_genre and a.cle = coalesce(la_cle, '')
                and a.cree_le > now() - interval '1 hour') then
    return false;
  end if;
  insert into public.alertes_securite (genre, cle, titre, detail)
  values (le_genre, coalesce(la_cle, ''), left(coalesce(le_titre, ''), 120), left(coalesce(le_detail, ''), 500));
  perform public.notifier(public.les_superadmins(), 'alerte_securite',
    left(coalesce(le_titre, ''), 120), left(coalesce(le_detail, ''), 500), '#/securite', null, null, true);
  return true;
exception when others then
  return false;
end $$;


create or replace function public.appelant()
returns text
language plpgsql stable security definer set search_path = public as $$
declare
  h  json;
  ip text;
begin
  h := nullif(current_setting('request.headers', true), '')::json;
  if h is null then return null; end if;
  if auth.uid() is not null then return 'c:' || auth.uid()::text; end if;
  ip := coalesce(nullif(btrim(h ->> 'cf-connecting-ip'), ''),
                 nullif(btrim(h ->> 'x-real-ip'), ''),
                 nullif(btrim(split_part(coalesce(h ->> 'x-forwarded-for', ''), ',', 1)), ''));
  if ip is null then return null; end if;
  return 'a:' || md5('bizzoo-debit:' || ip);
exception when others then
  return null;
end $$;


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


create or replace function public.commande_total(cible text) returns void
language plpgsql security definer set search_path = public as $$
declare avant text := coalesce(current_setting('bizzoo.interne', true), '');
begin
  -- C'est la base qui écrit ce total, pas un client : le verrou de la
  -- section suivante doit le laisser passer. Le drapeau est ensuite
  -- rendu tel qu'il était, pour ne pas ouvrir la porte au reste de
  -- l'appel.
  perform set_config('bizzoo.interne', 'oui', true);
  update public.commandes c
     set total = greatest(0,
           coalesce((select sum(l.prix * l.quantite)
                       from public.commande_lignes l
                      where l.commande_id = cible), 0)
           - greatest(0, coalesce(c.remise, 0)))
           -- Les frais de livraison s'ajoutent APRÈS la remise : un code
           -- promo ne les touche pas.
           + greatest(0, coalesce(c.frais_livraison, 0))
   where c.id = cible;
  perform set_config('bizzoo.interne', avant, true);
end $$;


create or replace function public.distance_trajet(
  de_lat double precision, de_lng double precision, a_lat double precision, a_lng double precision,
  out km numeric, out par_route boolean)
language plpgsql stable security definer set search_path = public as $$
declare
  m    int;
  dlat double precision;
  dlng double precision;
  h    double precision;
  coef numeric := coalesce((select p.livraison_coef from public.paiement p where p.id = 1), 1.3);
begin
  if public.grille_route(de_lat) = public.grille_route(a_lat)
     and public.grille_route(de_lng) = public.grille_route(a_lng) then
    km := 0; par_route := true;
    return;
  end if;
  select x.distance_m into m from public.distances_route x
   where x.o_lat = public.grille_route(de_lat) and x.o_lng = public.grille_route(de_lng)
     and x.d_lat = public.grille_route(a_lat) and x.d_lng = public.grille_route(a_lng);
  if m is not null then
    km := round(m / 1000.0, 3); par_route := true;
    return;
  end if;
  dlat := radians(a_lat - de_lat);
  dlng := radians(a_lng - de_lng);
  h := sin(dlat / 2) ^ 2 + cos(radians(de_lat)) * cos(radians(a_lat)) * sin(dlng / 2) ^ 2;
  km := round((2 * 6371 * asin(least(1, sqrt(h))) * coef)::numeric, 3);
  par_route := false;
end $$;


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


create or replace function public.grille_route(x double precision) returns numeric
language sql immutable as $$
  select (round((x * 2000)::numeric) / 2000)::numeric(9,4);
$$;


create or replace function public.les_superadmins() returns uuid[]
language sql stable security definer set search_path = public as $$
  select coalesce(array_agg(p.id), '{}'::uuid[])
    from public.profils p
   where p.actif and p.role = 'superadministrateur';
$$;


create or replace function public.livraison_active() returns boolean
language sql stable security definer set search_path = public as $$
  select coalesce((select p.livraison_latitude is not null and p.livraison_longitude is not null
                     from public.paiement p where p.id = 1), false);
$$;


create or replace function public.montant_lisible(n numeric, devise text default 'FCFA')
returns text
language sql immutable set search_path = public as $$
  select replace(to_char(coalesce(n, 0), 'FM999,999,999,990'), ',', ' ') || ' ' || coalesce(nullif(devise, ''), 'FCFA');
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


create or replace function public.trop_de_demandes(l_action text)
returns boolean
language plpgsql security definer set search_path = public as $$
declare
  -- Des variables simples, pas « %rowtype » : un fichier plus ancien,
  -- collé seul, doit pouvoir poser cette fonction sans la table.
  r_maxi int;
  r_secondes int;
  r_nom text;
  qui   text;
  debut timestamptz;
  n     int;
  de    text;
begin
  select g.maxi, g.secondes, g.nom into r_maxi, r_secondes, r_nom
    from public.debit_reglage g where g.action = l_action;
  if not found then return false; end if;
  qui := public.appelant();
  if qui is null then return false; end if;
  debut := to_timestamp(floor(extract(epoch from clock_timestamp()) / r_secondes) * r_secondes);
  insert into public.debits as d (action, cle, fenetre, appels)
  values (l_action, qui, debut, 1)
  on conflict (action, cle, fenetre) do update set appels = d.appels + 1
  returning d.appels into n;
  if n = r_maxi then
    de := case when left(qui, 2) = 'c:'
               then coalesce((select 'le compte ' || p.email from public.profils p
                               where p.id::text = substr(qui, 3) and p.email <> ''), 'un même compte client')
               else 'une même connexion' end;
    perform public.alerter_securite('debit', l_action || ':' || qui,
      'Sécurité : limite de demandes atteinte',
      r_maxi || ' demandes « ' || coalesce(nullif(r_nom, ''), l_action) || ' » en '
        || case when r_secondes % 60 = 0 then (r_secondes / 60) || ' min' else r_secondes || ' s' end
        || ' depuis ' || de || '. Les suivantes sont refusées jusqu''à la fin de cette durée.');
  end if;
  return n > r_maxi;
exception when others then
  return false;
end $$;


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


-- =========================================================
-- (4.13.0) LIVRAISON DE COLIS : BIZZOO porte un colis d'un lieu à un autre
--
--   Un client connecté touche « Livraison », dit OÙ RÉCUPÉRER le colis
--   (adresse, contact sur place) et OÙ LE LIVRER (adresse, destinataire).
--   La base compte les frais — le tarif au kilomètre des commandes, mesuré
--   entre les deux lieux —, le client les paie par Mobile Money, et la
--   course part aux livreurs comme celle d'une commande.
--
--   C'EST UNE COMMANDE, d'un genre à part (« colis ») : elle porte une
--   seule ligne, « Colis à livrer », à 0 franc, rangée dans une boutique de
--   service qui ne vend rien et reste fermée. Le paiement, la proposition
--   aux livreurs, le suivi, « J'ai bien reçu », le gain du livreur : tout
--   ce qui marche pour une commande marche pour elle, sans double.
--
--   Rien ne se prépare en boutique : la ligne est « prête » dès le
--   paiement, et le livreur qui prend la course peut partir.
-- =========================================================
alter table public.commandes add column if not exists genre_commande text not null default 'produits';
alter table public.commandes drop constraint if exists commandes_genre_commande;
alter table public.commandes add constraint commandes_genre_commande check (genre_commande in ('produits', 'colis'));
-- Ce que le client a demandé : { retrait, destinataire, description, vehicule }.
alter table public.commandes add column if not exists colis_fiche jsonb;

-- LE GENRE NE SE DÉCLARE PAS DE DEHORS : seule « creer_colis » le pose.
-- (SANS « security definer », exprès : « current_user » doit rester celui
-- de l'appel — « authenticated » depuis une application.)
create or replace function public.commande_colis_verrou() returns trigger
language plpgsql set search_path = public as $$
begin
  if current_user in ('anon', 'authenticated') then
    if tg_op = 'INSERT' then
      new.genre_commande := 'produits';
      new.colis_fiche := null;
    elsif new.genre_commande is distinct from old.genre_commande or new.colis_fiche is distinct from old.colis_fiche then
      raise exception 'Une livraison de colis se demande depuis l''écran « Livraison ».' using errcode = 'P0001';
    end if;
  end if;
  return new;
end $$;
drop trigger if exists commandes_colis_verrou on public.commandes;
create trigger commandes_colis_verrou
  before insert or update on public.commandes
  for each row execute function public.commande_colis_verrou();

-- LA BOUTIQUE DE SERVICE ET SA SEULE LIGNE. Fermée : elle n'apparaît chez
-- aucun client, et « creer_commande » refuse d'y commander. Sans prix : ce
-- qui se paie, ce sont les frais de livraison.
create or replace function public.socle_colis() returns void
language plpgsql security definer set search_path = public as $$
begin
  insert into public.boutiques (id, nom, description, actif, ordre)
  values ('bou_colis', 'Livraison de colis',
          'Service BIZZOO : un livreur récupère un colis et le livre. Cette boutique ne vend rien et reste fermée. Ne la supprimez pas.',
          false, 9999)
  on conflict (id) do nothing;
  insert into public.produits (id, boutique_id, nom, prix, sur_commande)
  values ('prod_colis', 'bou_colis', 'Colis à livrer', 0, true)
  on conflict (id) do nothing;
end $$;
revoke all on function public.socle_colis() from public, anon, authenticated;

-- Elle reste fermée, et sa ligne reste à 0 franc et commandable, quoi
-- qu'on touche dans BIZZOO Admin.
create or replace function public.boutique_colis_fermee() returns trigger
language plpgsql set search_path = public as $$
begin
  if new.id = 'bou_colis' then new.actif := false; end if;
  return new;
end $$;
drop trigger if exists boutiques_colis_fermee on public.boutiques;
create trigger boutiques_colis_fermee
  before insert or update on public.boutiques
  for each row execute function public.boutique_colis_fermee();

create or replace function public.produit_colis_fige() returns trigger
language plpgsql set search_path = public as $$
begin
  if new.id = 'prod_colis' then
    new.prix := 0;
    new.masque := false;
    new.sur_commande := true;
  end if;
  return new;
end $$;
drop trigger if exists produits_colis_fige on public.produits;
create trigger produits_colis_fige
  before insert or update on public.produits
  for each row execute function public.produit_colis_fige();

select public.socle_colis();

-- LE PRIX D'UNE COURSE, d'un lieu à l'autre : le forfait du véhicule
-- jusqu'au rayon, puis chaque kilomètre ENTAMÉ — le tarif des commandes,
-- mesuré entre les deux lieux. Null tant que la livraison au kilomètre
-- n'est pas en service. C'est ce montant que « creer_colis » fige.
create or replace function public.devis_colis(
  de_lat double precision, de_lng double precision,
  a_lat double precision, a_lng double precision, vehicule text default 'moto')
returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare
  r    public.paiement%rowtype;
  v    text := case when vehicule = 'tricycle' then 'tricycle' else 'moto' end;
  t    record;
  km   int;
  forf int;
  prix int;
begin
  select * into r from public.paiement where id = 1;
  if not found or r.livraison_latitude is null or r.livraison_longitude is null then
    return null;
  end if;
  if de_lat is null or de_lng is null or de_lat not between -90 and 90 or de_lng not between -180 and 180
     or (de_lat = 0 and de_lng = 0) then
    raise exception 'Indiquez où récupérer le colis : cherchez le lieu ou touchez la carte.' using errcode = 'P0001';
  end if;
  if a_lat is null or a_lng is null or a_lat not between -90 and 90 or a_lng not between -180 and 180
     or (a_lat = 0 and a_lng = 0) then
    raise exception 'Indiquez où livrer le colis : cherchez le lieu ou touchez la carte.' using errcode = 'P0001';
  end if;
  if public.grille_route(de_lat) = public.grille_route(a_lat)
     and public.grille_route(de_lng) = public.grille_route(a_lng) then
    raise exception 'Le lieu de récupération et le lieu de livraison sont au même endroit.' using errcode = 'P0001';
  end if;
  select d.km, d.par_route into t from public.distance_trajet(de_lat, de_lng, a_lat, a_lng) d;
  km := case when t.km > r.livraison_rayon_km then ceil(t.km - r.livraison_rayon_km)::int else 0 end;
  forf := case when v = 'tricycle' then r.tricycle_forfait else r.moto_forfait end;
  prix := case when v = 'tricycle' then r.tricycle_prix_km else r.moto_prix_km end;
  return jsonb_build_object(
    'colis', true,
    'vehicule', v,
    'distance_km', round(t.km, 1),
    'calcul', case when t.par_route then 'route' else 'vol_oiseau' end,
    'rayon_km', r.livraison_rayon_km,
    'km_factures', km,
    'forfait', forf,
    'prix_km', prix,
    'frais', forf + km * prix,
    'retrait', jsonb_build_object('latitude', round(de_lat::numeric, 6), 'longitude', round(de_lng::numeric, 6)),
    'destination', jsonb_build_object('latitude', round(a_lat::numeric, 6), 'longitude', round(a_lng::numeric, 6)));
end $$;
revoke all on function public.devis_colis(double precision, double precision, double precision, double precision, text)
  from public, anon;
grant execute on function public.devis_colis(double precision, double precision, double precision, double precision, text)
  to authenticated;

-- LA DEMANDE. Réservée à un compte client connecté : son numéro est ce qui
-- permet de le rappeler, et ce qui lui rend sa demande sur tout téléphone.
-- « demandeur » : { nom, tel, indicatif } — qui paie et suit la course.
-- « retrait » et « destinataire » : { nom, tel, indicatif, adresse,
-- latitude, longitude }.
create or replace function public.creer_colis(
  demandeur jsonb, retrait jsonb, destinataire jsonb,
  description text default '', vehicule text default 'moto')
returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  moi      uuid := auth.uid();
  nouvelle text := 'cmd_' || replace(gen_random_uuid()::text, '-', '');
  nombre   constant text := '\A-?\d+(\.\d+)?\Z';
  m_nom    text := left(btrim(coalesce(demandeur ->> 'nom', '')), 120);
  m_tel    text := left(regexp_replace(coalesce(demandeur ->> 'tel', ''), '\D', '', 'g'), 20);
  m_ind    text := left(coalesce(nullif(regexp_replace(coalesce(demandeur ->> 'indicatif', ''), '\D', '', 'g'), ''), '229'), 6);
  r_nom    text := left(btrim(coalesce(retrait ->> 'nom', '')), 120);
  r_tel    text := left(regexp_replace(coalesce(retrait ->> 'tel', ''), '\D', '', 'g'), 20);
  r_ind    text := left(coalesce(nullif(regexp_replace(coalesce(retrait ->> 'indicatif', ''), '\D', '', 'g'), ''), '229'), 6);
  r_adr    text := left(btrim(coalesce(retrait ->> 'adresse', '')), 300);
  r_lat    double precision := case when (retrait ->> 'latitude') ~ nombre then (retrait ->> 'latitude')::double precision end;
  r_lng    double precision := case when (retrait ->> 'longitude') ~ nombre then (retrait ->> 'longitude')::double precision end;
  d_nom    text := left(btrim(coalesce(destinataire ->> 'nom', '')), 120);
  d_tel    text := left(regexp_replace(coalesce(destinataire ->> 'tel', ''), '\D', '', 'g'), 20);
  d_ind    text := left(coalesce(nullif(regexp_replace(coalesce(destinataire ->> 'indicatif', ''), '\D', '', 'g'), ''), '229'), 6);
  d_adr    text := left(btrim(coalesce(destinataire ->> 'adresse', '')), 300);
  d_lat    double precision := case when (destinataire ->> 'latitude') ~ nombre then (destinataire ->> 'latitude')::double precision end;
  d_lng    double precision := case when (destinataire ->> 'longitude') ~ nombre then (destinataire ->> 'longitude')::double precision end;
  quoi     text := left(btrim(coalesce(description, '')), 300);
  devis    jsonb;
  frais    bigint;
  fiche    jsonb;
  bou      text;
begin
  if moi is null then
    raise exception 'Connectez-vous à votre compte BIZZOO pour faire livrer un colis.' using errcode = 'P0001';
  end if;
  if public.trop_de_demandes('creer_commande') then
    raise exception 'Trop de demandes en peu de temps. Patientez quelques minutes, puis réessayez.'
      using errcode = 'P0001';
  end if;
  if not public.livraison_active() then
    raise exception 'La livraison de colis n''est pas encore en service.' using errcode = 'P0001';
  end if;

  -- Un compte CLIENT : un compte de l'équipe ne demande pas de course pour
  -- lui-même. Un compte sans fiche la reçoit ici, comme pour une commande.
  if not exists (select 1 from public.clients k where k.id = moi) then
    if exists (select 1 from public.profils eq
                where eq.id = moi and (eq.actif or eq.role <> 'moderateur')) then
      raise exception 'Ce compte est un compte de l''équipe BIZZOO, pas un compte client. Pour faire livrer un colis, connectez-vous avec un compte client.'
        using errcode = 'P0001';
    end if;
    insert into public.clients (id, nom, tel, indicatif, adresse)
    values (moi, m_nom, m_tel, m_ind, '')
    on conflict (id) do nothing;
  end if;
  -- Ce que l'écran n'a pas donné se lit sur le compte.
  select coalesce(nullif(m_nom, ''), left(btrim(coalesce(k.nom, '')), 120)),
         coalesce(nullif(m_tel, ''), left(regexp_replace(coalesce(k.tel, ''), '\D', '', 'g'), 20)),
         case when m_tel = '' then coalesce(nullif(k.indicatif, ''), '229') else m_ind end
    into m_nom, m_tel, m_ind
    from public.clients k where k.id = moi;
  if coalesce(m_tel, '') = '' then
    raise exception 'Un numéro de téléphone est nécessaire pour vous joindre.' using errcode = 'P0001';
  end if;

  if length(r_adr) < 3 then
    raise exception 'Indiquez l''adresse où récupérer le colis.' using errcode = 'P0001';
  end if;
  if length(r_tel) < 6 then
    raise exception 'Indiquez le numéro de la personne chez qui récupérer le colis.' using errcode = 'P0001';
  end if;
  if length(d_adr) < 3 then
    raise exception 'Indiquez l''adresse où livrer le colis.' using errcode = 'P0001';
  end if;
  if d_nom = '' then
    raise exception 'Indiquez le nom de la personne qui reçoit le colis.' using errcode = 'P0001';
  end if;
  if length(d_tel) < 6 then
    raise exception 'Indiquez le numéro de la personne qui reçoit le colis.' using errcode = 'P0001';
  end if;
  if vehicule is not null and vehicule not in ('moto', 'tricycle') then
    raise exception 'Le véhicule : moto ou tricycle.' using errcode = 'P0001';
  end if;

  -- LE PRIX D'ABORD, avant d'écrire quoi que ce soit : une demande refusée
  -- ne prend pas de numéro « BZ- ».
  devis := public.devis_colis(r_lat, r_lng, d_lat, d_lng, vehicule);
  frais := (devis ->> 'frais')::bigint;
  if frais is null or frais < 100 then
    raise exception 'Le prix de cette course n''a pas pu être calculé. Réessayez.' using errcode = 'P0001';
  end if;

  if not exists (select 1 from public.produits p where p.id = 'prod_colis') then
    perform public.socle_colis();
  end if;

  fiche := jsonb_build_object(
    'retrait', jsonb_build_object('nom', coalesce(nullif(r_nom, ''), m_nom), 'tel', r_tel, 'indicatif', r_ind,
                 'adresse', r_adr, 'latitude', devis -> 'retrait' -> 'latitude',
                 'longitude', devis -> 'retrait' -> 'longitude'),
    'destinataire', jsonb_build_object('nom', d_nom, 'tel', d_tel, 'indicatif', d_ind,
                 'adresse', d_adr, 'latitude', devis -> 'destination' -> 'latitude',
                 'longitude', devis -> 'destination' -> 'longitude'),
    'description', quoi,
    'vehicule', devis ->> 'vehicule');

  perform set_config('bizzoo.interne', 'oui', true);
  insert into public.commandes
    (id, client_id, client_nom, client_tel, client_indicatif, client_adresse, note, genre_commande, colis_fiche)
  values (nouvelle, moi, m_nom, m_tel, m_ind, d_adr, quoi, 'colis', fiche);
  insert into public.commande_lignes (id, commande_id, produit_id, quantite, accompagnements)
  values ('lig_' || replace(gen_random_uuid()::text, '-', ''), nouvelle, 'prod_colis', 1, '[]'::jsonb);
  select l.boutique_id into bou from public.commande_lignes l where l.commande_id = nouvelle limit 1;

  -- Les frais, figés sur la commande : c'est tout ce qui se paie, et tout
  -- se paie en ligne, avant le départ.
  perform set_config('bizzoo.interne', 'oui', true);
  -- « lieu_retrait » : ce que BIZZOO Admin affiche sur la commande, pour
  -- qui la suit — où la prendre, à qui la porter.
  update public.commandes
     set devise = 'FCFA', frais_livraison = frais, livraison = devis,
         lieu_retrait = left(coalesce(nullif(r_nom, ''), m_nom) || ' — ' || r_adr || ' — Tél. +' || r_ind || ' ' || r_tel ||
                             E'\nÀ livrer à : ' || d_nom || ' — ' || d_adr || ' — Tél. +' || d_ind || ' ' || d_tel, 500)
   where id = nouvelle;
  perform public.commande_total(nouvelle);
  perform set_config('bizzoo.interne', 'oui', true);
  update public.commandes c
     set parts = jsonb_build_object(bou, jsonb_build_object('frais', 0, 'taux', 100, 'du', 0, 'acompte', 0)),
         acompte = c.total, taux_acompte = 100
   where c.id = nouvelle;
  perform set_config('bizzoo.interne', '', true);

  return (
    select jsonb_build_object(
      'id', c.id, 'numero', c.numero, 'total', c.total, 'devise', c.devise, 'etat', c.etat,
      'genre_commande', c.genre_commande, 'colis_fiche', c.colis_fiche,
      'code_promo', c.code_promo, 'remise', c.remise,
      'frais_livraison', c.frais_livraison, 'livraison', c.livraison,
      'taux_acompte', c.taux_acompte, 'acompte', c.acompte,
      'reste', greatest(0, c.total - c.acompte), 'parts', c.parts,
      'boutiques', jsonb_build_array(jsonb_build_object(
        'id', bou, 'nom', 'Livraison de colis', 'whatsapp', '', 'indicatif', '229',
        'montant', 0, 'a_encaisser', 0,
        'lignes', (select jsonb_agg(jsonb_build_object('nom', l.nom, 'code', l.code, 'reference', l.reference,
                            'prix', l.prix, 'produit_id', l.produit_id, 'quantite', l.quantite))
                     from public.commande_lignes l where l.commande_id = c.id))))
      from public.commandes c where c.id = nouvelle);
end $$;
revoke all on function public.creer_colis(jsonb, jsonb, jsonb, text, text) from public, anon;
grant execute on function public.creer_colis(jsonb, jsonb, jsonb, text, text) to authenticated;

-- PAYÉ, LE COLIS EST « PRÊT » : personne ne le prépare en boutique. Le
-- livreur qui prend la course peut partir le chercher aussitôt.
create or replace function public.colis_pret_au_paiement() returns trigger
language plpgsql security definer set search_path = public as $$
declare
  avant text := coalesce(current_setting('bizzoo.interne', true), '');
begin
  if new.etat = 'payee' and old.etat is distinct from new.etat and new.genre_commande = 'colis' then
    perform set_config('bizzoo.interne', 'oui', true);
    update public.commande_lignes set etat = 'preparee'
     where commande_id = new.id and etat in ('nouvelle', 'vue');
    perform set_config('bizzoo.interne', avant, true);
  end if;
  return new;
end $$;
drop trigger if exists commandes_colis_pret on public.commandes;
create trigger commandes_colis_pret
  after update of etat on public.commandes
  for each row execute function public.colis_pret_au_paiement();


-- ---------- (4.13.0) Ce qui change dans ce qui existait ----------
-- D'où l'on mesure les livreurs les plus proches : le lieu de récupération.
create or replace function public.point_retrait_course(commande text,
  out lat double precision, out lng double precision)
language plpgsql stable security definer set search_path = public as $$
begin
  -- (4.13.0) Un colis à faire porter : là où le client a dit de le prendre.
  select (to_jsonb(c) -> 'colis_fiche' -> 'retrait' ->> 'latitude')::double precision,
         (to_jsonb(c) -> 'colis_fiche' -> 'retrait' ->> 'longitude')::double precision
    into lat, lng
    from public.commandes c where c.id = commande and to_jsonb(c) ->> 'genre_commande' = 'colis';
  if lat is not null and lng is not null then return; end if;
  -- (4.16.1) Boutique multivendeur : le lieu du VENDEUR, où le livreur ira.
  select coalesce(vl.latitude, b.latitude), coalesce(vl.longitude, b.longitude) into lat, lng
    from public.commande_lignes l join public.boutiques b on b.id = l.boutique_id
    left join public.vendeurs_lieux vl on vl.vendeur_id::text = to_jsonb(l) ->> 'vendeur_id'
          and vl.latitude is not null and to_jsonb(b) ->> 'vendeurs' = 'multiples'
   where l.commande_id = commande and l.etat <> 'annulee'
     and coalesce(vl.latitude, b.latitude) is not null
     and coalesce(vl.longitude, b.longitude) is not null
   -- Un vendeur sans position passe après : la boutique n'est qu'un repli.
   order by (to_jsonb(l) ->> 'vendeur_id' is not null and vl.vendeur_id is null), b.id, l.id limit 1;
  if lat is null then
    select p.livraison_latitude, p.livraison_longitude into lat, lng
      from public.paiement p where p.id = 1;
  end if;
end $$;
revoke all on function public.point_retrait_course(text) from public, anon, authenticated;

-- La fiche du livreur : où récupérer, à qui livrer, ce qu'il y a à porter.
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

-- Pas de « Votre colis est prêt » pour un colis à faire porter.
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
