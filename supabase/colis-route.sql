-- =========================================================
-- BIZZOO 4.14.0 — Livraison de colis : la distance par la route
--
-- À passer une fois sur une base en 4.13.0 (supabase/colis.sql déjà
-- passé). Puis redéployer la fonction « distance-route ».
-- =========================================================

-- (4.1.0) Empruntées plus bas, recopiées telles quelles.
create or replace function public.grille_route(x double precision) returns numeric
language sql immutable as $$
  select (round((x * 2000)::numeric) / 2000)::numeric(9,4);
$$;


-- =========================================================
-- (4.14.0) LIVRAISON DE COLIS : la distance PAR LA ROUTE
--
--   Le prix d'une course de colis se comptait à vol d'oiseau × coefficient :
--   la route n'était mesurée qu'au départ d'une boutique ou du point BIZZOO.
--   Un colis part de n'importe où : la fonction serveur « distance-route »
--   mesure désormais aussi ce trajet-là, POUR UN COMPTE CONNECTÉ seulement
--   (c'est BIZZOO qui paie Google), et l'écrit dans le même cache. Le devis
--   (« devis_colis », par « distance_trajet ») le lit sans rien changer.
--
--   Trois garde-fous : les deux lieux à moins de 150 km du point BIZZOO,
--   40 trajets nouveaux par compte et par jour, et le plafond du jour
--   commun à toutes les distances.
-- =========================================================
create table if not exists public.routes_colis_comptes (
  compte uuid not null,
  jour   date not null default current_date,
  nombre int  not null default 0,
  primary key (compte, jour)
);
alter table public.routes_colis_comptes enable row level security;
revoke all on public.routes_colis_comptes from public, anon, authenticated;

-- Pour la fonction serveur seulement : ce trajet est-il déjà connu ?
create or replace function public.route_connue_colis(
  qui uuid, de_lat double precision, de_lng double precision, a_lat double precision, a_lng double precision)
returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare
  r       public.paiement%rowtype;
  dm      int;
  plafond constant int := 1000;
  par_compte constant int := 40;
  loin    constant numeric := 150;
begin
  select * into r from public.paiement where id = 1;
  if not found or r.livraison_latitude is null or r.livraison_longitude is null then
    return jsonb_build_object('point', false);
  end if;
  if qui is null
     or de_lat is null or de_lng is null or a_lat is null or a_lng is null
     or de_lat not between -90 and 90 or de_lng not between -180 and 180
     or a_lat not between -90 and 90 or a_lng not between -180 and 180
     or (de_lat = 0 and de_lng = 0) or (a_lat = 0 and a_lng = 0) then
    return jsonb_build_object('point', true, 'invalide', true);
  end if;
  -- Ni l'un ni l'autre lieu à l'autre bout du monde : à vol d'oiseau,
  -- depuis le point BIZZOO.
  if 2 * 6371 * asin(least(1, sqrt(sin(radians(de_lat - r.livraison_latitude) / 2) ^ 2
       + cos(radians(r.livraison_latitude)) * cos(radians(de_lat))
         * sin(radians(de_lng - r.livraison_longitude) / 2) ^ 2))) > loin
     or 2 * 6371 * asin(least(1, sqrt(sin(radians(a_lat - r.livraison_latitude) / 2) ^ 2
       + cos(radians(r.livraison_latitude)) * cos(radians(a_lat))
         * sin(radians(a_lng - r.livraison_longitude) / 2) ^ 2))) > loin then
    return jsonb_build_object('point', true, 'invalide', true);
  end if;
  select x.distance_m into dm from public.distances_route x
   where x.o_lat = public.grille_route(de_lat) and x.o_lng = public.grille_route(de_lng)
     and x.d_lat = public.grille_route(a_lat) and x.d_lng = public.grille_route(a_lng);
  return jsonb_build_object(
    'point', true,
    'origine', jsonb_build_object('latitude', de_lat, 'longitude', de_lng),
    'distance_m', dm,
    'plafond_atteint', dm is null and (
      (select count(*) from public.distances_route x where x.cree_le > now() - interval '1 day') >= plafond
      or coalesce((select k.nombre from public.routes_colis_comptes k
                    where k.compte = qui and k.jour = current_date), 0) >= par_compte));
end $$;
revoke all on function public.route_connue_colis(uuid, double precision, double precision, double precision, double precision)
  from public, anon, authenticated;
grant execute on function public.route_connue_colis(uuid, double precision, double precision, double precision, double precision)
  to service_role;

-- Pour la fonction serveur seulement : le trajet que Google a rendu.
create or replace function public.enregistrer_route_colis(
  qui uuid, de_lat double precision, de_lng double precision, a_lat double precision, a_lng double precision,
  distance_m int)
returns jsonb
language plpgsql security definer set search_path = public as $$
declare etat jsonb := public.route_connue_colis(qui, de_lat, de_lng, a_lat, a_lng);
begin
  if coalesce((etat ->> 'invalide')::boolean, false) or not coalesce((etat ->> 'point')::boolean, false) then
    return jsonb_build_object('ok', false);
  end if;
  if distance_m is null or distance_m <= 0 or distance_m > 1000000 then
    raise exception 'Distance de route invalide';
  end if;
  insert into public.distances_route as x (o_lat, o_lng, d_lat, d_lng, distance_m, cree_le)
  values (public.grille_route(de_lat), public.grille_route(de_lng),
          public.grille_route(a_lat), public.grille_route(a_lng), distance_m, now())
  on conflict on constraint distances_route_pkey
  do update set distance_m = excluded.distance_m, cree_le = now();
  insert into public.routes_colis_comptes as k (compte, jour, nombre)
  values (qui, current_date, 1)
  on conflict (compte, jour) do update set nombre = k.nombre + 1;
  -- Le compteur ne garde que les derniers jours.
  delete from public.routes_colis_comptes k where k.jour < current_date - 7;
  return jsonb_build_object('ok', true);
end $$;
revoke all on function public.enregistrer_route_colis(uuid, double precision, double precision, double precision, double precision, int)
  from public, anon, authenticated;
grant execute on function public.enregistrer_route_colis(uuid, double precision, double precision, double precision, double precision, int)
  to service_role;
