-- =========================================================
-- BIZZOO 4.11.0 — Le suivi des livreurs tient application fermée
--
--   Constat du 12/12/2026 : sur 65 livreurs « disponibles », 6 avaient
--   donné une position dans l'heure. Le suivi s'arrêtait dès qu'Android
--   fermait l'application, et ne repartait qu'à sa réouverture.
--
--   1. LE JETON DE SUIVI DURE TRENTE JOURS (seize heures jusqu'ici) :
--      un service arrêté peut repartir des jours plus tard.
--   2. L'ÉTAT DU TÉLÉPHONE de chaque livreur se déclare et se lit :
--      version, notifications, position « toujours », batterie,
--      localisation. BIZZOO voit qui est mal réglé sans l'appeler.
--   3. LE SERVEUR RÉVEILLE le suivi qui se tait : un signal silencieux
--      toutes les 8 minutes au plus, par la fonction « reveiller-suivi »
--      (à déployer).
--
-- À coller dans Supabase → SQL Editor → New query → Run. Relançable.
-- =========================================================

-- (4.1.0) Empruntées plus bas, recopiées telles quelles.
create or replace function public.boutique_du_compte() returns text
language sql stable security definer set search_path = public as $$
  select boutique_id from public.profils
   where id = auth.uid() and actif and public.role_courant() is not null;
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


create or replace function public.est_compte_enseigne() returns boolean
language sql stable security definer set search_path = public as $$
  select coalesce((
    select p.role in ('administrateur', 'moderateur') and p.boutique_id is null
      from public.profils p
     where p.id = auth.uid() and p.actif), false)
     and public.role_courant() is not null;
$$;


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


create or replace function public.administre(cible text) returns boolean
language sql stable security definer set search_path = public as $$
  select public.est_super()
      or public.droit_enseigne('boutiques')
      or (public.est_admin() and cible is not null
          and cible = public.boutique_du_compte());
$$;


create or replace function public.coord_valable(valeur double precision, borne double precision)
returns double precision
language sql immutable as $$
  select case when valeur is null
                or valeur <> valeur              -- « NaN » ne s'égale pas lui-même
                or valeur < -borne or valeur > borne
              then null else valeur end;
$$;


create or replace function public.est_admin_bizzoo() returns boolean
language sql stable security definer set search_path = public as $$
  select coalesce(public.role_courant() = 'administrateur', false)
     and public.est_compte_enseigne();
$$;


create or replace function public.est_livreur() returns boolean
language sql stable security definer set search_path = public as $$
  select coalesce(public.role_courant() = 'livreur', false);
$$;


create or replace function public.livreur_en_course(qui uuid) returns boolean
language sql stable security definer set search_path = public as $$
  select exists (
    select 1 from public.commande_lignes l
      join public.commandes c on c.id = l.commande_id
     where l.livreur_id = qui and c.etat = 'payee'
       and l.etat in ('nouvelle', 'vue', 'preparee', 'en_livraison'));
$$;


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

-- ---------- (4.11.0) 0. Le jeton de suivi : trente jours ----------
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

-- ---------- (4.11.0) 1. L'état du téléphone de chaque livreur ----------
-- « Pourquoi sa position n'arrive pas ? » Jusqu'ici il fallait l'appeler.
-- BIZZOO Admin déclare désormais, à l'ouverture de « Mes courses », ce que
-- le téléphone permet : la version de l'application, les notifications, la
-- position (« toujours » ou non), la batterie, la localisation. Rien de
-- personnel — quatre oui/non, une version, une marque.
create table if not exists public.telephones_livreurs (
  profil_id  uuid primary key references public.profils(id) on delete cascade,
  etat       jsonb not null default '{}'::jsonb,
  declare_le timestamptz not null default now()
);
alter table public.telephones_livreurs enable row level security;
-- Qui voit la position d'un livreur voit l'état de son téléphone.
drop policy if exists "telephones livreurs lecture" on public.telephones_livreurs;
create policy "telephones livreurs lecture" on public.telephones_livreurs
  for select to authenticated
  using (profil_id = auth.uid()
         or public.est_super()
         or public.est_admin_bizzoo()
         or exists (select 1 from public.profils p
                     where p.id = telephones_livreurs.profil_id
                       and public.administre(p.boutique_id)));
revoke all on public.telephones_livreurs from public, anon, authenticated;
grant select on public.telephones_livreurs to authenticated;

-- Le livreur déclare le sien. Rien n'est cru tel quel : chaque valeur est
-- relue, bornée, et ce qui n'est pas attendu est ignoré.
create or replace function public.declarer_etat_telephone(etat jsonb)
returns boolean
language plpgsql security definer set search_path = public as $$
declare
  moi uuid := auth.uid();
  e   jsonb := coalesce(etat, '{}'::jsonb);
  propre jsonb;
begin
  if moi is null or not public.est_livreur() or jsonb_typeof(e) <> 'object' then return false; end if;
  propre := jsonb_strip_nulls(jsonb_build_object(
    'plateforme', case when e ->> 'plateforme' in ('android', 'ios', 'web') then e ->> 'plateforme' else 'web' end,
    'application', nullif(left(regexp_replace(coalesce(e ->> 'application', ''), '[^0-9A-Za-z._-]', '', 'g'), 20), ''),
    'code', case when e ->> 'code' ~ '\A[0-9]{1,6}\Z' then (e ->> 'code')::int end,
    'ecrans', case when e ->> 'ecrans' ~ '\A[0-9]{1,6}\Z' then (e ->> 'ecrans')::int end,
    'android', case when e ->> 'android' ~ '\A[0-9]{1,3}\Z' then (e ->> 'android')::int end,
    'marque', nullif(left(regexp_replace(coalesce(e ->> 'marque', ''), '[^0-9A-Za-z ._-]', '', 'g'), 40), ''),
    'modele', nullif(left(regexp_replace(coalesce(e ->> 'modele', ''), '[^0-9A-Za-z ._()+-]', '', 'g'), 60), ''),
    'notifications', case when jsonb_typeof(e -> 'notifications') = 'boolean' then (e -> 'notifications')::boolean end,
    'position', case when e ->> 'position' in ('aucune', 'utilisation', 'toujours') then e ->> 'position' end,
    'batterie', case when jsonb_typeof(e -> 'batterie') = 'boolean' then (e -> 'batterie')::boolean end,
    'localisation', case when jsonb_typeof(e -> 'localisation') = 'boolean' then (e -> 'localisation')::boolean end,
    'suivi', case when jsonb_typeof(e -> 'suivi') = 'boolean' then (e -> 'suivi')::boolean end,
    'push', case when jsonb_typeof(e -> 'push') = 'boolean' then (e -> 'push')::boolean end));
  insert into public.telephones_livreurs as t (profil_id, etat, declare_le)
  values (moi, propre, now())
  on conflict (profil_id) do update set etat = excluded.etat, declare_le = now();
  return true;
end $$;
revoke all on function public.declarer_etat_telephone(jsonb) from public, anon;
grant execute on function public.declarer_etat_telephone(jsonb) to authenticated;

-- BIZZOO Personnel (« Localiser un livreur ») : le même état, pour qui a
-- ce menu.
create or replace function public.rh_telephones_livreurs() returns jsonb
language plpgsql stable security definer set search_path = public as $$
begin
  if not public.rh_menu_ouvert('livreurs') then
    raise exception 'Votre compte n''a pas accès à la localisation des livreurs';
  end if;
  return coalesce((
    select jsonb_object_agg(t.profil_id::text, t.etat || jsonb_build_object('declare_le', t.declare_le))
      from public.telephones_livreurs t), '{}'::jsonb);
end $$;
revoke all on function public.rh_telephones_livreurs() from public, anon;
grant execute on function public.rh_telephones_livreurs() to authenticated;

-- ---------- (4.11.0) 2. Le serveur réveille le suivi qui s'est arrêté ----------
-- Android arrête le service de position (application balayée, économie de
-- batterie) : le livreur reste « disponible », mais plus rien n'arrive.
-- Toutes les deux minutes, la base cherche les livreurs disponibles (ou en
-- course) dont la position se tait, et demande à la fonction « reveiller-suivi »
-- de leur envoyer un signal SILENCIEUX : l'application, réveillée, relance
-- son suivi. Rien ne s'affiche sur le téléphone.
alter table public.suivis_livreurs add column if not exists reveille_le timestamptz;

-- Qui réveiller, et avec quels téléphones. Réservé au serveur. Un livreur
-- n'est pas réveillé plus d'une fois toutes les 8 minutes ; muet depuis plus
-- de six heures (téléphone éteint, application retirée), une fois par heure.
create or replace function public.suivis_a_reveiller() returns jsonb
language plpgsql security definer set search_path = public as $$
declare jetons jsonb;
begin
  with cibles as (
    select s.profil_id
      from public.suivis_livreurs s
      join public.profils p on p.id = s.profil_id
      left join public.positions_livreurs pl on pl.profil_id = s.profil_id
     where s.expire_le > now() and p.actif and p.role = 'livreur'
       and (public.livreur_en_course(p.id)
            or (coalesce(p.disponible, true) and not coalesce(p.courses_bloquees, false)))
       and coalesce(pl.enregistre_le, s.cree_le) < now()
           - case when public.livreur_en_course(p.id) then interval '4 minutes' else interval '8 minutes' end
       and (s.reveille_le is null or s.reveille_le < now()
           - case when coalesce(pl.enregistre_le, s.cree_le) < now() - interval '6 hours'
                  then interval '1 hour' else interval '8 minutes' end)
       and exists (select 1 from public.appareils_push a
                    where a.compte = p.id and a.application = 'admin')
     order by s.reveille_le nulls first
     limit 100
       for update of s skip locked),
  notes as (
    update public.suivis_livreurs s set reveille_le = now()
      from cibles c where s.profil_id = c.profil_id
    returning s.profil_id)
  select coalesce(jsonb_agg(a.jeton), '[]'::jsonb) into jetons
    from public.appareils_push a
   where a.application = 'admin' and a.compte in (select n.profil_id from notes n);
  return jetons;
end $$;
revoke all on function public.suivis_a_reveiller() from public, anon, authenticated;

-- L'horloge : s'il y a quelqu'un à réveiller, une demande à la fonction
-- « reveiller-suivi » — à part de celle des notifications, pour qu'une
-- panne ici ne touche jamais aux alertes de course. Son adresse se déduit
-- de celle des notifications (push_reglage). Jamais bloquant.
create or replace function public.reveiller_suivis() returns boolean
language plpgsql security definer set search_path = public as $$
declare adresse text;
begin
  if to_regprocedure('net.http_post(text,jsonb,jsonb,jsonb,integer)') is null then return false; end if;
  select r.url into adresse from public.push_reglage r where r.id = 1;
  if coalesce(adresse, '') = '' or adresse !~ '/envoyer-push/?\Z' then return false; end if;
  adresse := regexp_replace(adresse, '/envoyer-push/?\Z', '/reveiller-suivi');
  if not exists (
    select 1 from public.suivis_livreurs s
      left join public.positions_livreurs pl on pl.profil_id = s.profil_id
     where s.expire_le > now()
       and coalesce(pl.enregistre_le, s.cree_le) < now() - interval '4 minutes'
       and (s.reveille_le is null or s.reveille_le < now() - interval '8 minutes')) then
    return false;
  end if;
  begin
    perform net.http_post(adresse, '{}'::jsonb,
      '{}'::jsonb, '{"Content-Type": "application/json"}'::jsonb, 20000);
  exception when others then
    raise warning 'reveiller_suivis : %', sqlerrm;
    return false;
  end;
  return true;
end $$;
revoke all on function public.reveiller_suivis() from public, anon, authenticated;

do $$
begin
  if exists (select 1 from pg_extension where extname = 'pg_cron') then
    perform cron.schedule('suivi-reveil', '*/2 * * * *', 'select public.reveiller_suivis()');
  end if;
end $$;
