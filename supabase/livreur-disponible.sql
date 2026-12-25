-- =========================================================
-- BIZZOO 3.70.0 — Le livreur « disponible » : sa position, application fermée
--
--   La course va d'abord au livreur le plus proche (cascade-courses.sql).
--   Pour savoir qui est le plus proche, il faut des positions fraîches —
--   même quand le livreur n'a pas l'application ouverte :
--     - BIZZOO Admin → Livraisons : « Disponible pour les courses »
--       (allumé par défaut ; le livreur l'éteint en fin de journée) ;
--     - allumé, le service Android de BIZZOO Admin 3.70.0 envoie sa position
--       toutes les 3 minutes, application fermée (« position_livreur »),
--       toutes les 20 secondes pendant une course ;
--     - éteint, plus de position hors course, et il ne fait plus partie des
--       trois plus proches.
--   BIZZOO Admin 3.68.0 (déjà installé) n'appelle pas « position_livreur » :
--   rien ne change pour lui.
--
-- À coller dans Supabase → SQL Editor → New query → Run. Relançable.
-- =========================================================

alter table public.profils add column if not exists disponible boolean not null default true;

-- (3.70.0) Lues par les fonctions plus bas (déjà là sur une base en service).
create table if not exists public.refus_courses (
  id          bigserial primary key,
  commande_id text not null references public.commandes(id) on delete cascade,
  boutique_id text not null references public.boutiques(id) on delete cascade,
  livreur_id  uuid references public.profils(id) on delete set null,
  motif       text not null default '',
  refuse_le   timestamptz not null default now()
);
create index if not exists refus_courses_commande on public.refus_courses(commande_id, refuse_le desc);
alter table public.refus_courses enable row level security;
revoke all on public.refus_courses from anon, authenticated;
revoke all on sequence public.refus_courses_id_seq from anon, authenticated;

create table if not exists public.cascade_reglage (
  id            int primary key default 1 check (id = 1),
  actif         boolean not null default true,
  delai_s       int not null default 30 check (delai_s between 10 and 600),
  rangs         int not null default 3 check (rangs between 1 and 10),
  fraicheur_min int not null default 60 check (fraicheur_min between 5 and 1440)
);
insert into public.cascade_reglage (id) values (1) on conflict (id) do nothing;
alter table public.cascade_reglage enable row level security;
revoke all on public.cascade_reglage from anon, authenticated;

-- Où en est la course : qui a été alerté, dans quel ordre, et quand passer
-- au suivant. Une ligne par commande ; un nouveau tour (course annulée par
-- son livreur) la remet à zéro.
create table if not exists public.courses_cascade (
  commande_id text primary key references public.commandes(id) on delete cascade,
  ordre       uuid[] not null default '{}',
  etape       int not null default 0,
  tous        boolean not null default false,
  alertes     uuid[] not null default '{}',
  prochaine   timestamptz,
  lancee_le   timestamptz not null default now(),
  reprise     boolean not null default false
);
create index if not exists courses_cascade_prochaine on public.courses_cascade (prochaine)
  where prochaine is not null;
alter table public.courses_cascade enable row level security;
revoke all on public.courses_cascade from anon, authenticated;

-- Le point d'où l'on mesure : la boutique où récupérer (la première qui a
-- une position, en livraison groupée), sinon le point BIZZOO.

create table if not exists public.suivis_livreurs (
  profil_id   uuid primary key references public.profils(id) on delete cascade,
  jeton_hash  text not null,
  expire_le   timestamptz not null,
  cree_le     timestamptz not null default now()
);
alter table public.suivis_livreurs enable row level security;
-- Aucune règle : personne ne lit ni n'écrit la table, sinon ces fonctions.
revoke all on table public.suivis_livreurs from public, anon, authenticated;
-- (3.70.0) L'ancien jeton reste valable 10 minutes après un renouvellement.
alter table public.suivis_livreurs add column if not exists jeton_hash_precedent text;
alter table public.suivis_livreurs add column if not exists precedent_expire_le timestamptz;

-- (3.70.0) Empruntées plus bas, recopiées telles quelles.
create or replace function public.rh_est_admin() returns boolean
language sql stable security definer set search_path = public as $$
  select exists (select 1 from public.rh_employes
                  where compte_id = auth.uid() and etat = 'actif' and (administration or ceo));
$$;

create or replace function public.rh_moi() returns uuid
language sql stable security definer set search_path = public as $$
  select id from public.rh_employes where compte_id = auth.uid() and etat = 'actif';
$$;

create or replace function public.rh_mon_profil() returns uuid
language sql stable security definer set search_path = public as $$
  select profil_id from public.rh_employes where compte_id = auth.uid() and etat = 'actif';
$$;

-- (3.70.0) Empruntées plus bas, recopiées telles quelles.
create or replace function public.rh_menu_ouvert(cle text) returns boolean
language plpgsql stable security definer set search_path = public as $$
declare
  v_moi uuid := public.rh_moi();
  v_profil uuid := public.rh_mon_profil();
begin
  if public.rh_est_admin() then
    return true;
  end if;
  if v_moi is null then
    return false;
  end if;
  if to_regclass('public.rh_acces_menus') is null then
    return cle in ('mails', 'discussions', 'missions', 'rapports');
  end if;
  if v_profil is null and not exists (select 1 from public.rh_profils p where p.responsable_id = v_moi) then
    return cle in ('mails', 'discussions', 'depenses');
  end if;
  return exists (
    select 1 from public.rh_acces_menus a
      join public.rh_profils p on p.id = a.profil_id
     where a.menu = cle
       and (p.responsable_id = v_moi or (a.qui = 'membres' and p.id = v_profil)));
end $$;

-- (3.70.0) Empruntées plus bas, recopiées telles quelles.
create or replace function public.candidats_course(commande text)
returns uuid[]
language plpgsql stable security definer set search_path = public as $$
declare
  boutiques text[];
  qui       uuid[];
  besoin    text;
  vs        text[];
  v         text;
begin
  select array_agg(distinct l.boutique_id) into boutiques
    from public.commande_lignes l
   where l.commande_id = commande and l.etat <> 'annulee' and l.boutique_id is not null;
  if boutiques is null then return '{}'; end if;
  select c.livraison ->> 'vehicule' into besoin from public.commandes c where c.id = commande;
  vs := case besoin when 'tricycle' then array['tricycle']
                    when 'moto' then array['moto', 'tricycle']
                    else array[null::text] end;
  if array_length(boutiques, 1) = 1 then
    foreach v in array vs loop
      select array_agg(p.id order by p.id) into qui
        from public.profils p
       where p.role = 'livreur' and p.actif and not p.courses_bloquees and p.boutique_id = boutiques[1]
         and (v is null or p.vehicule = v)
         and exists (select 1 from public.positions_livreurs pl where pl.profil_id = p.id)
         -- (3.70.0) Ceux qui l'ont refusée ne comptent plus : si toute la
         -- boutique l'a refusée, elle passe aux tricycles, puis à BIZZOO.
         and not exists (select 1 from public.refus_courses r
                          where r.commande_id = commande and r.livreur_id = p.id);
      if qui is not null then return qui; end if;
    end loop;
  end if;
  foreach v in array vs loop
    select array_agg(p.id order by p.id) into qui
      from public.profils p
     where p.role = 'livreur' and p.actif and not p.courses_bloquees and p.boutique_id is null
       and (v is null or p.vehicule = v)
       and exists (select 1 from public.positions_livreurs pl where pl.profil_id = p.id)
       and not exists (select 1 from public.refus_courses r
                        where r.commande_id = commande and r.livreur_id = p.id);
    if qui is not null then return qui; end if;
  end loop;
  return '{}';
end $$;
revoke all on function public.candidats_course(text) from public, anon, authenticated;

create or replace function public.coord_valable(valeur double precision, borne double precision)
returns double precision
language sql immutable as $$
  select case when valeur is null
                or valeur <> valeur              -- « NaN » ne s'égale pas lui-même
                or valeur < -borne or valeur > borne
              then null else valeur end;
$$;
revoke all on function public.coord_valable(double precision, double precision)
  from public, anon, authenticated;
grant execute on function public.coord_valable(double precision, double precision)
  to anon, authenticated;

create or replace function public.est_livreur() returns boolean
language sql stable security definer set search_path = public as $$
  select coalesce(public.role_courant() = 'livreur', false);
$$;
revoke all on function public.est_livreur() from public, anon, authenticated;
grant execute on function public.est_livreur() to authenticated;

create or replace function public.livreur_en_course(qui uuid) returns boolean
language sql stable security definer set search_path = public as $$
  select exists (
    select 1 from public.commande_lignes l
      join public.commandes c on c.id = l.commande_id
     where l.livreur_id = qui and c.etat = 'payee'
       and l.etat in ('nouvelle', 'vue', 'preparee', 'en_livraison'));
$$;
revoke all on function public.livreur_en_course(uuid) from public, anon, authenticated;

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

create or replace function public.tous_livreurs_course(commande text)
returns uuid[]
language plpgsql stable security definer set search_path = public as $$
declare besoin text;
begin
  select c.livraison ->> 'vehicule' into besoin from public.commandes c where c.id = commande;
  return coalesce((
    select array_agg(distinct x.id order by x.id) from (
      select unnest(public.candidats_course(commande)) as id
      union
      select p.id from public.profils p
       where p.role = 'livreur' and p.actif and not p.courses_bloquees and p.boutique_id is null
         and (besoin is null or besoin not in ('moto', 'tricycle')
              or p.vehicule = besoin or (besoin = 'moto' and p.vehicule = 'tricycle'))
         and exists (select 1 from public.positions_livreurs pl where pl.profil_id = p.id)
         and not exists (select 1 from public.refus_courses r
                          where r.commande_id = commande and r.livreur_id = p.id)) x), '{}');
end $$;
revoke all on function public.tous_livreurs_course(text) from public, anon, authenticated;

-- Empruntées par les fonctions plus bas, recopiées telles quelles.
-- ---------- Ce que ce fichier change ----------
-- « Localiser un livreur » (BIZZOO Personnel) : suivi actif = jeton valable
-- ET position de moins de 15 minutes.
create or replace function public.rh_localiser_livreurs() returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare
  coef numeric := coalesce((select livraison_coef from public.paiement where id = 1), 1.3);
  seuil int;
begin
  if not public.rh_menu_ouvert('livreurs') then
    raise exception 'Votre compte n''a pas accès à la localisation des livreurs';
  end if;
  -- Le seuil du « livreur muet » vit dans les réglages du suivi : sans
  -- eux (fichier rejoué seul sur une base plus ancienne), 15 minutes.
  begin
    select (to_jsonb(r) ->> 'position_min')::int into seuil from public.rh_reglages_suivi r where r.id;
  exception when others then
    seuil := null;
  end;
  seuil := coalesce(seuil, 15);
  return jsonb_build_object(
    'coef', coef,
    'maintenant', now(),
    'seuil_muet_min', seuil,
    'livreurs', (select coalesce(jsonb_agg(x.l order by (x.l ->> 'en_course')::boolean desc, x.l ->> 'nom'), '[]')
      from (
        select jsonb_build_object(
          'id', p.id,
          'nom', coalesce(nullif(btrim(p.nom), ''), p.email, 'Livreur'),
          'tel', coalesce(p.tel, ''),
          'vehicule', coalesce(p.vehicule, 'moto'),
          'boutique', (select b.nom from public.boutiques b where b.id = p.boutique_id),
          'position', case when pl.profil_id is null then null else jsonb_build_object(
              'latitude', pl.latitude, 'longitude', pl.longitude, 'precision', pl.precision_m,
              'adresse', pl.adresse, 'le', pl.enregistre_le) end,
          'en_course', public.livreur_en_course(p.id),
          -- (3.70.0) Actif : un jeton valable ET une position de moins de
          -- 15 minutes — un téléphone éteint ne passe plus pour suivi.
          'suivi_actif', exists (select 1 from public.suivis_livreurs s
                                  where s.profil_id = p.id and s.expire_le > now())
                         and coalesce(pl.enregistre_le > now() - interval '15 minutes', false),
          -- En route vers un client, et rien reçu de son téléphone depuis
          -- le seuil (compté depuis la course acceptée s'il n'a jamais rien envoyé).
          'muet', exists (select 1 from public.commande_lignes l
                            join public.commandes c on c.id = l.commande_id
                           where l.livreur_id = p.id and c.etat = 'payee' and l.etat = 'en_livraison'
                             and now() - greatest(pl.enregistre_le, l.recu_le, c.paye_le) > make_interval(mins => seuil)),
          'courses', (select coalesce(jsonb_agg(jsonb_build_object(
              'commande', k.commande_id, 'numero', k.numero, 'client', k.client_nom,
              'adresse', k.client_adresse, 'etat', k.etat, 'boutique', k.boutique,
              'retrait', case when k.b_lat is null then null
                              else jsonb_build_object('latitude', k.b_lat, 'longitude', k.b_lng) end,
              'destination', case when k.d_lat is null then null
                                  else jsonb_build_object('latitude', k.d_lat, 'longitude', k.d_lng) end,
              'distance_km', case when k.d_lat is null or pl.profil_id is null then null else round((
                  2 * 6371 * asin(least(1, sqrt(
                    sin(radians(k.d_lat - pl.latitude) / 2) ^ 2
                    + cos(radians(pl.latitude)) * cos(radians(k.d_lat))
                      * sin(radians(k.d_lng - pl.longitude) / 2) ^ 2))) * coef)::numeric, 1) end)
              order by k.numero), '[]')
            from (
              select c.id as commande_id, c.numero, c.client_nom, c.client_adresse,
                     (array['nouvelle', 'vue', 'preparee', 'en_livraison'])[
                       min(array_position(array['nouvelle', 'vue', 'preparee', 'en_livraison'], l.etat))] as etat,
                     max(b.nom) as boutique, max(b.latitude) as b_lat, max(b.longitude) as b_lng,
                     public.coord_valable((c.livraison #>> '{destination,latitude}')::double precision, 90) as d_lat,
                     public.coord_valable((c.livraison #>> '{destination,longitude}')::double precision, 180) as d_lng
                from public.commande_lignes l
                join public.commandes c on c.id = l.commande_id
                left join public.boutiques b on b.id = l.boutique_id
               where l.livreur_id = p.id and c.etat = 'payee'
                 and l.etat in ('nouvelle', 'vue', 'preparee', 'en_livraison')
               group by c.id, c.numero, c.client_nom, c.client_adresse, c.livraison) k)
        ) as l
          from public.profils p
          left join public.positions_livreurs pl on pl.profil_id = p.id
         where p.role = 'livreur' and p.actif
      ) x));
end $$;
revoke all on function public.rh_localiser_livreurs() from public, anon;
grant execute on function public.rh_localiser_livreurs() to authenticated, service_role;

create or replace function public.fermer_suivi_livreur(tout boolean default false)
returns boolean
language plpgsql security definer set search_path = public as $$
declare moi uuid := auth.uid();
begin
  if moi is null or not public.est_livreur() then return false; end if;
  if not coalesce(tout, false)
     and (public.livreur_en_course(moi)
          or exists (select 1 from public.profils p
                      where p.id = moi and p.disponible and not p.courses_bloquees)) then
    return false;
  end if;
  delete from public.suivis_livreurs where profil_id = moi;
  return found;
end $$;
revoke all on function public.fermer_suivi_livreur(boolean) from public, anon;
grant execute on function public.fermer_suivi_livreur(boolean) to authenticated;

create or replace function public.position_en_course(jeton text, lat double precision,
  lng double precision, precision_m int default null)
returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  qui uuid;
  la double precision := public.coord_valable(lat, 90);
  lo double precision := public.coord_valable(lng, 180);
  derniere timestamptz;
begin
  select s.profil_id into qui from public.suivis_livreurs s
   where (s.jeton_hash = encode(sha256(convert_to(coalesce(jeton, ''), 'UTF8')), 'hex')
          and s.expire_le > now())
      -- (3.70.0) L'ancien jeton, 10 minutes après un renouvellement.
      or (s.jeton_hash_precedent = encode(sha256(convert_to(coalesce(jeton, ''), 'UTF8')), 'hex')
          and s.precedent_expire_le > now());
  if qui is null then
    raise exception 'Suivi expiré : ouvrez BIZZOO Admin pour le reprendre.' using errcode = '42501';
  end if;
  if not exists (select 1 from public.profils p where p.id = qui and p.actif and p.role = 'livreur') then
    delete from public.suivis_livreurs where profil_id = qui;
    return jsonb_build_object('continuer', false);
  end if;
  if not public.livreur_en_course(qui) then
    delete from public.suivis_livreurs where profil_id = qui;
    return jsonb_build_object('continuer', false);
  end if;
  if la is null or lo is null or (la = 0 and lo = 0) then
    return jsonb_build_object('continuer', true);
  end if;
  -- Pas plus d'une écriture toutes les 5 secondes.
  select enregistre_le into derniere from public.positions_livreurs where profil_id = qui;
  if derniere is null or derniere < now() - interval '5 seconds' then
    insert into public.positions_livreurs (profil_id, latitude, longitude, precision_m, adresse, enregistre_le)
    values (qui, la, lo, greatest(0, precision_m), '', now())
    on conflict (profil_id) do update
       set latitude = excluded.latitude, longitude = excluded.longitude,
           precision_m = excluded.precision_m, enregistre_le = now();
  end if;
  return jsonb_build_object('continuer', true);
end $$;
revoke all on function public.position_en_course(text, double precision, double precision, int) from public;
grant execute on function public.position_en_course(text, double precision, double precision, int)
  to anon, authenticated;

create or replace function public.signaler_ma_position(
  lat double precision, lng double precision, precision_m int default null)
returns boolean
language plpgsql security definer set search_path = public as $$
declare
  moi uuid := auth.uid();
  la  double precision := public.coord_valable(lat, 90);
  lo  double precision := public.coord_valable(lng, 180);
begin
  if moi is null or not public.est_livreur() then return false; end if;
  if la is null or lo is null or (la = 0 and lo = 0) then return false; end if;
  -- (3.70.0) « Pas disponible » et sans course : sa position ne part pas.
  if exists (select 1 from public.profils p where p.id = moi and not p.disponible)
     and not public.livreur_en_course(moi) then
    return false;
  end if;
  update public.positions_livreurs
     set latitude = la, longitude = lo, precision_m = greatest(0, signaler_ma_position.precision_m),
         enregistre_le = now()
   where profil_id = moi and enregistre_le < now() - interval '30 seconds';
  return found;
end $$;
revoke all on function public.signaler_ma_position(double precision, double precision, int) from public, anon;
grant execute on function public.signaler_ma_position(double precision, double precision, int) to authenticated;

-- (3.75.0) La version d'aujourd'hui reçoit aussi l'état de la localisation
-- et l'âge de la mesure (supabase/localisation-livreur.sql) : ses colonnes,
-- et l'ancienne signature retirée, pour que rejouer ce fichier la pose.
alter table public.positions_livreurs add column if not exists fix_le timestamptz;
alter table public.positions_livreurs add column if not exists localisation_coupee_le timestamptz;
drop function if exists public.position_livreur(text, double precision, double precision, int);
create or replace function public.position_livreur(jeton text, lat double precision,
  lng double precision, precision_m int default null, localisation boolean default null, age_s int default null)
returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  qui uuid;
  p   public.profils%rowtype;
  la  double precision := public.coord_valable(lat, 90);
  lo  double precision := public.coord_valable(lng, 180);
  en_course boolean;
  derniere timestamptz;
  pas      interval;
begin
  select s.profil_id into qui from public.suivis_livreurs s
   where (s.jeton_hash = encode(sha256(convert_to(coalesce(jeton, ''), 'UTF8')), 'hex')
          and s.expire_le > now())
      or (s.jeton_hash_precedent = encode(sha256(convert_to(coalesce(jeton, ''), 'UTF8')), 'hex')
          and s.precedent_expire_le > now());
  if qui is null then
    raise exception 'Suivi expiré : ouvrez BIZZOO Admin pour le reprendre.' using errcode = '42501';
  end if;
  -- Le service travaille encore avec l'ancien jeton (le nouveau attend que
  -- la page revienne à l'écran) : il le garde tant qu'il s'en sert.
  update public.suivis_livreurs set precedent_expire_le = now() + interval '10 minutes'
   where profil_id = qui
     and jeton_hash_precedent = encode(sha256(convert_to(coalesce(jeton, ''), 'UTF8')), 'hex')
     and precedent_expire_le < now() + interval '5 minutes';
  select * into p from public.profils x where x.id = qui;
  if not found or not p.actif or p.role <> 'livreur' then
    delete from public.suivis_livreurs where profil_id = qui;
    return jsonb_build_object('continuer', false, 'en_course', false);
  end if;
  en_course := public.livreur_en_course(qui);
  if not en_course and (not coalesce(p.disponible, true) or p.courses_bloquees) then
    -- Le suivi s'arrête : « Localiser un livreur » ne le montre plus actif.
    delete from public.suivis_livreurs where profil_id = qui;
    return jsonb_build_object('continuer', false, 'en_course', false);
  end if;
  -- APPLICATION FERMÉE DES JOURS DURANT : tant que le téléphone se manifeste,
  -- le jeton ne meurt pas ((4.11.0) trente jours après le dernier signe ;
  -- une écriture par jour au plus).
  update public.suivis_livreurs set expire_le = now() + interval '30 days'
   where profil_id = qui and expire_le < now() + interval '29 days';
  -- (3.75.0) La localisation du téléphone : coupée, ou revenue. Retenu
  -- aussitôt, sans attendre une position valable.
  if localisation is not null then
    update public.positions_livreurs
       set localisation_coupee_le = case when localisation then null else now() end
     where profil_id = qui
       and ((localisation and localisation_coupee_le is not null)
            or (not localisation and localisation_coupee_le is null));
  end if;
  if la is null or lo is null or (la = 0 and lo = 0) then
    return jsonb_build_object('continuer', true, 'en_course', en_course);
  end if;
  -- Pas plus d'une écriture toutes les 5 secondes en course, toutes les 30
  -- secondes libre. Seule une position déjà là (compte validé) se met à jour.
  select pl.enregistre_le into derniere from public.positions_livreurs pl where pl.profil_id = qui;
  pas := case when en_course then interval '5 seconds' else interval '30 seconds' end;
  if derniere is not null and derniere < now() - pas then
    update public.positions_livreurs
       set latitude = la, longitude = lo, precision_m = greatest(0, position_livreur.precision_m),
           enregistre_le = now(),
           -- (3.75.0) Quand la position a vraiment été mesurée.
           fix_le = now() - make_interval(secs => greatest(0, least(coalesce(age_s, 0), 864000)))
     where profil_id = qui;
  end if;
  return jsonb_build_object('continuer', true, 'en_course', en_course);
end $$;
revoke all on function public.position_livreur(text, double precision, double precision, int, boolean, int) from public;
grant execute on function public.position_livreur(text, double precision, double precision, int, boolean, int)
  to anon, authenticated;

create or replace function public.regler_disponibilite(dispo boolean)
returns boolean
language plpgsql security definer set search_path = public as $$
declare moi uuid := auth.uid();
begin
  if moi is null or not public.est_livreur() then
    raise exception 'Réservé aux livreurs.' using errcode = '42501';
  end if;
  update public.profils set disponible = coalesce(dispo, true) where id = moi;
  -- Éteint et sans course : le suivi s'arrête aussi en base.
  if not coalesce(dispo, true) and not public.livreur_en_course(moi) then
    delete from public.suivis_livreurs where profil_id = moi;
  end if;
  return coalesce(dispo, true);
end $$;
revoke all on function public.regler_disponibilite(boolean) from public, anon;
grant execute on function public.regler_disponibilite(boolean) to authenticated;

create or replace function public.ouvrir_suivi_livreur() returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  moi uuid := auth.uid();
  jeton text;
begin
  if moi is null or not public.est_livreur() then
    raise exception 'Seul un livreur ouvre un suivi de position.' using errcode = '42501';
  end if;
  -- (3.70.0) Rien à suivre — ni course, ni « disponible » — : pas de jeton,
  -- et « Localiser un livreur » ne le montre pas suivi.
  if not public.livreur_en_course(moi)
     and not exists (select 1 from public.profils p
                      where p.id = moi and p.disponible and not p.courses_bloquees) then
    delete from public.suivis_livreurs where profil_id = moi;
    return jsonb_build_object('jeton', null, 'en_course', false, 'disponible', false);
  end if;
  jeton := replace(gen_random_uuid()::text || gen_random_uuid()::text, '-', '');
  insert into public.suivis_livreurs as s (profil_id, jeton_hash, expire_le, cree_le)
  -- (4.11.0) Trente jours, et non plus seize heures : un service qu'Android a
  -- arrêté doit pouvoir repartir des jours plus tard sans que le livreur
  -- rouvre l'application. Le jeton ne sert toujours qu'à écrire SA position,
  -- et s'efface dès qu'il n'est plus disponible.
  values (moi, encode(sha256(convert_to(jeton, 'UTF8')), 'hex'), now() + interval '30 days', now())
  on conflict (profil_id) do update
     set jeton_hash = excluded.jeton_hash, expire_le = excluded.expire_le, cree_le = now(),
         -- (3.70.0) L'ancien reste bon 10 minutes, s'il l'était encore.
         jeton_hash_precedent = case when s.expire_le > now() then s.jeton_hash end,
         precedent_expire_le = case when s.expire_le > now() then now() + interval '10 minutes' end;
  return jsonb_build_object('jeton', jeton, 'en_course', public.livreur_en_course(moi),
                            -- (3.70.0) Libre mais disponible (et pas suspendu) : le
                            -- téléphone suit aussi. Une base d'avant ne le dit pas.
                            'disponible', coalesce((select p.disponible and not p.courses_bloquees
                                                      from public.profils p where p.id = moi), true),
                            'expire_le', now() + interval '30 days');
end $$;
revoke all on function public.ouvrir_suivi_livreur() from public, anon;
grant execute on function public.ouvrir_suivi_livreur() to authenticated;

create or replace function public.plus_proches_course(commande text, combien int)
returns uuid[]
language plpgsql stable security definer set search_path = public as $$
declare
  pt     record;
  fraich int;
  boutq  uuid[];
begin
  select * into pt from public.point_retrait_course(commande);
  select coalesce(r.fraicheur_min, 60) into fraich from public.cascade_reglage r where r.id = 1;
  boutq := public.candidats_course(commande);
  return coalesce((
    select array_agg(x.id order by x.rang, x.km nulls last, x.id)
      from (select p.id,
                   -- Ceux qui pouvaient déjà la prendre (sa boutique) d'abord.
                   case when p.id = any(boutq) then 0 else 1 end as rang,
                   case when pt.lat is null then null else
                     2 * 6371 * asin(least(1, sqrt(
                       sin(radians(pl.latitude - pt.lat) / 2) ^ 2
                       + cos(radians(pt.lat)) * cos(radians(pl.latitude))
                         * sin(radians(pl.longitude - pt.lng) / 2) ^ 2))) end as km
              from unnest(public.tous_livreurs_course(commande)) as c(id)
              join public.profils p on p.id = c.id
              join public.positions_livreurs pl on pl.profil_id = p.id
             where pl.enregistre_le > now() - make_interval(mins => coalesce(fraich, 60))
               -- (3.70.0) « Pas disponible » : jamais parmi les plus proches.
               and p.disponible
               and not public.livreur_en_course(p.id)
             order by 2, 3 nulls last, 1
             limit greatest(coalesce(combien, 3), 0)) x), '{}');
end $$;
revoke all on function public.plus_proches_course(text, int) from public, anon, authenticated;
