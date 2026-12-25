-- =========================================================
-- BIZZOO 3.64.0 — La livraison au kilomètre, et le solde des livreurs
--
--   LES FRAIS se comptent du point BIZZOO jusqu'au client : un forfait
--   jusqu'à 10 km, puis un prix par kilomètre entamé — 1 000 F + 100 F/km
--   à moto, 4 000 F + 500 F/km en tricycle. Une commande se livre en
--   tricycle dès qu'UN de ses produits l'exige. Un seul frais par
--   commande, payé en ligne avec l'acompte. La position du client est
--   obligatoire.
--   UN SEUL LIVREUR par commande ; une commande en tricycle ne se propose
--   et ne se confie qu'à un livreur en tricycle.
--   LE LIVREUR touche 80 % des frais des commandes qu'il remet ; il
--   demande ses reversements, que le superadministrateur valide.
--
--   TANT QUE LE POINT BIZZOO N'EST PAS RÉGLÉ (Réglages → Livraison), RIEN
--   NE CHANGE : chaque boutique garde ses frais.
--
-- À coller dans Supabase → SQL Editor → New query → Run. Relançable.
-- =========================================================

-- Les colonnes de la livraison au kilomètre (3.64.0).
-- (3.81.0) Empruntées plus bas, recopiées telles quelles.
-- (4.1.0) Empruntées plus bas, recopiées telles quelles.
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
revoke all on function public.appelant() from public, anon, authenticated;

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
revoke all on function public.alerter_securite(text, text, text, text) from public, anon, authenticated;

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
revoke all on function public.trop_de_demandes(text) from public, anon, authenticated;

create or replace function public.livreurs_rayon_course(commande text, km numeric)
returns uuid[]
language plpgsql stable security definer set search_path = public as $$
declare
  pt     record;
  fraich int;
begin
  select * into pt from public.point_retrait_course(commande);
  if pt.lat is null or coalesce(km, 0) <= 0 then return '{}'; end if;
  select coalesce(r.fraicheur_min, 60) into fraich from public.cascade_reglage r where r.id = 1;
  return coalesce((
    select array_agg(distinct x.id) from (
      -- Les livreurs de la boutique elle-même (« candidats_course » rend
      -- ceux de BIZZOO quand elle n'en a pas : ceux-là passent par le rayon).
      select c.id
        from unnest(public.candidats_course(commande)) as c(id)
        join public.profils p on p.id = c.id and p.boutique_id is not null
      union
      select c.id
        from unnest(public.tous_livreurs_course(commande)) as c(id)
        join public.positions_livreurs pl on pl.profil_id = c.id
       where pl.enregistre_le > now() - make_interval(mins => coalesce(fraich, 60))
         and 2 * 6371 * asin(least(1, sqrt(
               sin(radians(pl.latitude - pt.lat) / 2) ^ 2
               + cos(radians(pt.lat)) * cos(radians(pl.latitude))
                 * sin(radians(pl.longitude - pt.lng) / 2) ^ 2))) <= km) x), '{}');
end $$;
revoke all on function public.livreurs_rayon_course(text, numeric) from public, anon, authenticated;

create or replace function public.numeros_operations(ops jsonb) returns text
language sql immutable set search_path = public as $$
  select case when n = 0 then '' when n <= 6 then l6
              else l6 || ' et ' || (n - 6) || ' autre' || case when n - 6 > 1 then 's' else '' end end
    from (select count(*)::int as n,
                 string_agg(e ->> 'numero', ', ' order by o) filter (where o <= 6) as l6
            from jsonb_array_elements(coalesce(ops -> 'commandes', '[]'::jsonb)) with ordinality as t(e, o)) x;
$$;
revoke all on function public.numeros_operations(jsonb) from public, anon, authenticated;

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
-- Celles de la commande que les déclencheurs plus bas lisent.
alter table public.commandes add column if not exists acompte int;
alter table public.commandes add column if not exists client_id uuid;
alter table public.commandes add column if not exists compte_supprime boolean not null default false;
alter table public.commandes   add column if not exists fournisseur_ref text not null default '';
alter table public.commandes add column if not exists frais_livraison bigint not null default 0;
alter table public.commandes add column if not exists parts jsonb;
alter table public.commandes add column if not exists revendeur boolean not null default false;
alter table public.commandes add column if not exists taux_acompte int;
alter table public.commandes   add column if not exists tentative_le timestamptz;
alter table public.commandes   add column if not exists transaction_annoncee text not null default '';
alter table public.commandes add column if not exists verse int;

-- (3.70.0) Lue par « candidats_course » plus bas (déjà là sur une base en service).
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

-- (3.70.0) Lues par les fonctions plus bas (déjà là sur une base en service).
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

-- (3.70.0) Lues par les fonctions plus bas (déjà là sur une base en service).
alter table public.profils add column if not exists disponible boolean not null default true;

-- (3.73.0) Empruntées plus bas, recopiées telles quelles.
create or replace function public.point_retrait_produit(produit text) returns text
language plpgsql stable security definer set search_path = public as $$
declare r text;
begin
  select case when pp.vendeur_id is not null and pp.taux_vendeur is not null and b.vendeurs = 'multiples'
              then 'v:' || pp.vendeur_id::text else p.boutique_id end
    into r
    from public.produits p
    join public.boutiques b on b.id = p.boutique_id
    left join public.produits_prive pp on pp.produit_id = p.id
   where p.id = produit;
  return r;
end $$;
revoke all on function public.point_retrait_produit(text) from public, anon, authenticated;

create or replace function public.points_commande(cible text) returns text[]
language plpgsql stable security definer set search_path = public as $$
begin
  return array(select distinct case when l.vendeur_id is not null and b.vendeurs = 'multiples'
                                    then 'v:' || l.vendeur_id::text else l.boutique_id end
                 from public.commande_lignes l
                 join public.boutiques b on b.id = l.boutique_id
                where l.commande_id = cible and l.boutique_id is not null);
end $$;
revoke all on function public.points_commande(text) from public, anon, authenticated;

create or replace function public.vendeur_ouvert(cible uuid) returns boolean
language plpgsql stable security definer set search_path = public as $$
begin
  return coalesce((select public.boutique_ouverte(l.ouvertures) from public.vendeurs_lieux l
                    where l.vendeur_id = cible), true);
end $$;
grant execute on function public.vendeur_ouvert(uuid) to anon, authenticated;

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

-- (3.73.0) Empruntées plus bas, recopiées telles quelles.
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
revoke all on function public.distance_trajet(double precision, double precision, double precision, double precision)
  from public, anon, authenticated;

-- (3.73.0) Empruntées plus bas, recopiées telles quelles.
create or replace function public.devis_tournee(
  boutiques text[], latitude double precision, longitude double precision, vehicule text default 'moto')
returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare
  r      public.paiement%rowtype;
  v      text := case when vehicule = 'tricycle' then 'tricycle' else 'moto' end;
  ids    text[] := '{}';
  noms   text[] := '{}';
  lats   double precision[] := '{}';
  lngs   double precision[] := '{}';
  sans   boolean[] := '{}';
  n      int;
  w      int;
  d      numeric[] := '{}';
  routes int := 0;
  tron   int := 0;
  t      record;
  i      int;
  j      int;
  k      int;
  a      int[];
  c      int[];
  meil   int[];
  cout   numeric;
  best   numeric;
  tmp    int;
  libre  boolean[];
  dist   numeric;
  km     int;
  forf   int;
  prix   int;
  sup    int;
  etapes jsonb := '[]'::jsonb;
  b      record;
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
  -- Les boutiques, une fois chacune, dans un ordre fixe (leur identifiant) :
  -- à distances égales, la base et l'application choisissent la même.
  -- (3.78.0) Un lieu « v:<vendeur> » est un vendeur d'une boutique à
  -- vendeurs multiples : son nom, SA position (jamais celle de la boutique
  -- multivendeur), le point BIZZOO s'il n'en a pas encore. Un arrêt comme
  -- un autre, avec son supplément.
  for b in select k.cle as id,
                  case when k.vendeur then coalesce(nullif(btrim(vl.nom), ''), nullif(btrim(pv.nom), ''), 'Vendeur')
                       else x.nom end as nom,
                  case when k.vendeur then vl.latitude else x.latitude end as latitude,
                  case when k.vendeur then vl.longitude else x.longitude end as longitude
             from (select distinct u.cle0 as cle, u.cle0 like 'v:%' as vendeur
                     from unnest(coalesce(boutiques, '{}')) as u(cle0) where u.cle0 is not null) k
             left join public.boutiques x on not k.vendeur and x.id = k.cle
             left join public.profils pv on k.vendeur and pv.id::text = substr(k.cle, 3) and pv.role = 'vendeur'
             left join public.vendeurs_lieux vl on k.vendeur and vl.vendeur_id::text = substr(k.cle, 3)
            where x.id is not null or pv.id is not null
            order by k.cle collate "C" loop
    ids  := ids || b.id;
    noms := noms || coalesce(b.nom, '');
    if b.latitude is null or b.longitude is null or (b.latitude = 0 and b.longitude = 0)
       or b.latitude not between -90 and 90 or b.longitude not between -180 and 180 then
      lats := lats || r.livraison_latitude; lngs := lngs || r.livraison_longitude; sans := sans || true;
    else
      lats := lats || b.latitude; lngs := lngs || b.longitude; sans := sans || false;
    end if;
  end loop;
  n := coalesce(array_length(ids, 1), 0);
  if n = 0 then
    -- Aucune boutique connue : du point BIZZOO, comme avant, sans supplément.
    lats := array[r.livraison_latitude]; lngs := array[r.livraison_longitude];
    ids := array[null::text]; noms := array['BIZZOO']; sans := array[false];
  end if;
  w := greatest(n, 1);
  -- Les tronçons : d[(i-1)*(w+1)+j], j = w+1 étant le client.
  for i in 1 .. w loop
    for j in 1 .. w + 1 loop
      if j = i then
        d := d || 0::numeric;
      else
        select * into t from public.distance_trajet(lats[i], lngs[i],
          case when j <= w then lats[j] else latitude end,
          case when j <= w then lngs[j] else longitude end);
        d := d || t.km;
      end if;
    end loop;
  end loop;

  -- L'ordre le plus court.
  a := array(select generate_series(1, w));
  meil := a;
  if w <= 7 then
    -- Toutes les possibilités (algorithme de Heap) ; à égalité, la première.
    c := array_fill(0, array[w]);
    best := null;
    loop
      cout := 0;
      for k in 1 .. w - 1 loop cout := cout + d[(a[k] - 1) * (w + 1) + a[k + 1]]; end loop;
      cout := cout + d[(a[w] - 1) * (w + 1) + w + 1];
      if best is null or cout < best then best := cout; meil := a; end if;
      i := 1;
      while i < w and c[i + 1] >= i loop
        c[i + 1] := 0; i := i + 1;
      end loop;
      exit when i >= w;
      if i % 2 = 0 then
        tmp := a[1]; a[1] := a[i + 1]; a[i + 1] := tmp;
      else
        tmp := a[c[i + 1] + 1]; a[c[i + 1] + 1] := a[i + 1]; a[i + 1] := tmp;
      end if;
      c[i + 1] := c[i + 1] + 1;
    end loop;
  else
    -- Plus de 7 boutiques : de la plus proche en plus proche, en essayant
    -- chaque boutique de départ.
    best := null;
    for i in 1 .. w loop
      libre := array_fill(true, array[w]);
      a := array[i]; libre[i] := false; cout := 0;
      for k in 2 .. w loop
        tmp := null;
        for j in 1 .. w loop
          if libre[j] and (tmp is null or d[(a[k - 1] - 1) * (w + 1) + j] < d[(a[k - 1] - 1) * (w + 1) + tmp]) then
            tmp := j;
          end if;
        end loop;
        cout := cout + d[(a[k - 1] - 1) * (w + 1) + tmp];
        a := a || tmp; libre[tmp] := false;
      end loop;
      cout := cout + d[(a[w] - 1) * (w + 1) + w + 1];
      if best is null or cout < best then best := cout; meil := a; end if;
    end loop;
  end if;

  -- Les étapes, dans l'ordre, avec le tronçon qui mène à la suivante.
  dist := 0;
  for k in 1 .. w loop
    i := meil[k];
    j := case when k < w then meil[k + 1] else w + 1 end;
    dist := dist + d[(i - 1) * (w + 1) + j];
    tron := tron + 1;
    select * into t from public.distance_trajet(lats[i], lngs[i],
      case when j <= w then lats[j] else latitude end,
      case when j <= w then lngs[j] else longitude end);
    if t.par_route then routes := routes + 1; end if;
    if n > 0 then
      etapes := etapes || (jsonb_build_object(
        'boutique_id', case when ids[i] like 'v:%' then null else ids[i] end, 'nom', noms[i],
        'latitude', round(lats[i]::numeric, 6), 'longitude', round(lngs[i]::numeric, 6),
        'sans_position', sans[i],
        'vers_suivante_km', round(d[(i - 1) * (w + 1) + j], 1)) ||
        case when ids[i] like 'v:%' then jsonb_build_object('vendeur_id', substr(ids[i], 3))
             else '{}'::jsonb end);
    end if;
  end loop;

  km := case when dist > r.livraison_rayon_km then ceil(dist - r.livraison_rayon_km)::int else 0 end;
  forf := case when v = 'tricycle' then r.tricycle_forfait else r.moto_forfait end;
  prix := case when v = 'tricycle' then r.tricycle_prix_km else r.moto_prix_km end;
  -- (3.74.1) Le supplément ne vaut que pour une commande GROUPÉE (deux
  -- boutiques ou plus) ; une seule boutique : forfait + km, sans plus.
  sup  := case when n > 1 then coalesce(r.livraison_supplement_boutique, 0) else 0 end;
  return jsonb_build_object(
    'vehicule', v,
    'distance_km', round(dist, 1),
    'calcul', case when routes = tron then 'route' when routes = 0 then 'vol_oiseau' else 'mixte' end,
    'rayon_km', r.livraison_rayon_km,
    'km_factures', km,
    'forfait', forf,
    'prix_km', prix,
    'supplement_boutique', sup,
    'nb_boutiques', n,
    'supplements', n * sup,
    'frais', forf + km * prix + n * sup,
    'tournee', etapes,
    'point', jsonb_build_object('latitude', r.livraison_latitude, 'longitude', r.livraison_longitude),
    'destination', jsonb_build_object('latitude', round(latitude::numeric, 6),
                                      'longitude', round(longitude::numeric, 6)));
end $$;
revoke all on function public.devis_tournee(text[], double precision, double precision, text) from public;
grant execute on function public.devis_tournee(text[], double precision, double precision, text) to anon, authenticated;

-- (3.73.0) Empruntées plus bas, recopiées telles quelles.
create or replace function public.rh_est_ceo() returns boolean
language sql stable security definer set search_path = public as $$
  select exists (select 1 from public.rh_employes
                  where compte_id = auth.uid() and etat = 'actif' and ceo);
$$;

create or replace function public.rh_mon_nom() returns text
language sql stable security definer set search_path = public as $$
  select coalesce((select btrim(coalesce(e.prenoms, '') || ' ' || coalesce(e.nom, ''))
                     from public.rh_employes e where e.compte_id = auth.uid() and e.etat = 'actif'), '');
$$;
revoke all on function public.rh_mon_nom() from public, anon;
grant execute on function public.rh_mon_nom() to authenticated, service_role;

-- (3.73.0) Empruntées plus bas, recopiées telles quelles.
create or replace function public.decideur_reversement() returns text
language sql stable security definer set search_path = public as $$
  select case when public.est_super() then public.nom_du_compte()
              else coalesce(nullif(public.rh_mon_nom(), ''), public.nom_du_compte()) end;
$$;
revoke all on function public.decideur_reversement() from public, anon, authenticated;

create or replace function public.rh_reversements_acces() returns boolean
language plpgsql stable security definer set search_path = public as $$
begin
  return public.rh_est_ceo() or exists (
    select 1 from public.rh_employes e join public.rh_profils p on p.id = e.profil_id
     where e.compte_id = auth.uid() and e.etat = 'actif' and p.comptabilite);
exception when undefined_table or undefined_column then
  -- Une base d'avant BIZZOO Personnel ou d'avant la comptabilité :
  -- personne n'y a l'accès, et les listes restent au superadministrateur.
  return false;
end $$;
revoke all on function public.rh_reversements_acces() from public, anon;
grant execute on function public.rh_reversements_acces() to authenticated;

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

-- (3.70.0) Empruntées plus bas, recopiées telles quelles.
create or replace function public.horloge_cascade()
returns boolean
language plpgsql stable security definer set search_path = public as $$
declare ok boolean := false;
begin
  if to_regclass('cron.job') is null then return false; end if;
  execute 'select exists (select 1 from cron.job where jobname = ''courses-cascade'' and active)' into ok;
  return coalesce(ok, false);
exception when others then
  return false;
end $$;
revoke all on function public.horloge_cascade() from public, anon, authenticated;

-- (3.70.0) Empruntées plus bas, recopiées telles quelles.
create or replace function public.alerter_course(commande text, qui uuid[], titre text, entete text default '')
returns int
language plpgsql security definer set search_path = public as $$
declare
  f    jsonb;
  deja uuid[];
begin
  select k.alertes into deja from public.courses_cascade k where k.commande_id = commande;
  qui := array(select distinct x from unnest(coalesce(qui, '{}'::uuid[])) as x
                where x is not null and not (x = any(coalesce(deja, '{}'::uuid[]))));
  if array_length(qui, 1) is null then return 0; end if;
  f := public.fiche_demande(commande);
  if f is null then return 0; end if;
  update public.notifications n
     set type = n.type || '_avant_' || n.id, lue_le = coalesce(n.lue_le, now())
   where n.commande_id = commande
     and n.type in ('course_proposee', 'course_prise')
     and n.destinataire = any(qui);
  update public.courses_cascade k set alertes = k.alertes || qui where k.commande_id = commande;
  return public.notifier(qui, 'course_proposee', titre,
    coalesce(nullif(entete, '') || E'\n', '') || public.texte_demande(f),
    -- (3.73.0) La touche ouvre CETTE course, pas la liste.
    '#/livraisons/' || commande, commande, null, true);
end $$;
revoke all on function public.alerter_course(text, uuid[], text, text) from public, anon, authenticated;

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

-- (4.7.0) Les colonnes que la cascade lit : l'étape « à moins de … km ».
alter table public.cascade_reglage add column if not exists rayon_km numeric not null default 5
  check (rayon_km between 0 and 100);
alter table public.cascade_reglage add column if not exists delai_rayon_s int not null default 60
  check (delai_rayon_s between 10 and 600);
alter table public.courses_cascade add column if not exists rayon boolean not null default false;

-- (3.70.0) Empruntées plus bas, recopiées telles quelles.
create or replace function public.avancer_cascade(commande text)
returns int
language plpgsql security definer set search_path = public as $$
declare
  k      public.courses_cascade%rowtype;
  r      public.cascade_reglage%rowtype;
  num    text;
  titre  text;
  qui    uuid;
  n      int := 0;
begin
  -- Même ordre de verrous que « prendre_course » (la commande, puis la
  -- cascade) : on n'alerte jamais le suivant d'une course en train d'être prise.
  perform 1 from public.commandes c where c.id = commande for update;
  select * into k from public.courses_cascade x where x.commande_id = commande for update;
  if not found or k.tous then return 0; end if;
  if public.course_a_prendre(commande) <> 1 then
    update public.courses_cascade x set prochaine = null where x.commande_id = commande;
    return 0;
  end if;
  select * into r from public.cascade_reglage x where x.id = 1;
  if not public.horloge_cascade() then r.actif := false; end if;
  select c.numero into num from public.commandes c where c.id = commande;
  if k.reprise then
    titre := 'Course à reprendre — ' || coalesce(num, '');
  elsif (select count(distinct l.boutique_id) from public.commande_lignes l
          where l.commande_id = commande and l.etat <> 'annulee') > 1 then
    titre := 'Livraison groupée — ' || coalesce(num, '');
  else
    titre := 'Nouvelle course — ' || coalesce(num, '');
  end if;

  -- Le suivant de l'ordre, s'il peut encore la prendre.
  while k.etape < coalesce(array_length(k.ordre, 1), 0) loop
    k.etape := k.etape + 1;
    qui := k.ordre[k.etape];
    if qui = any(public.tous_livreurs_course(commande)) and not public.livreur_en_course(qui) then
      update public.courses_cascade x
         set etape = k.etape, prochaine = now() + make_interval(secs => coalesce(r.delai_s, 30))
       where x.commande_id = commande;
      n := public.alerter_course(commande, array[qui], titre,
        'Vous êtes parmi les plus proches : touchez « Commande reçue » dans les ' ||
        coalesce(r.delai_s, 30) || ' secondes, sinon elle passe au livreur suivant.');
      if n > 0 then return n; end if;
    end if;
  end loop;

  -- (4.7.0) Personne (plus) dans l'ordre : d'abord ceux qui sont à moins
  -- de « rayon_km » du retrait, seuls, pendant « delai_rayon_s » — un
  -- livreur trop loin n'est dérangé qu'en dernier recours. Personne de
  -- nouveau dans le rayon : on n'attend pas.
  if coalesce(r.actif, true) and not k.rayon and coalesce(r.rayon_km, 0) > 0 then
    update public.courses_cascade x
       set etape = k.etape, rayon = true, prochaine = now() + make_interval(secs => coalesce(r.delai_rayon_s, 60))
     where x.commande_id = commande;
    n := public.alerter_course(commande, public.livreurs_rayon_course(commande, r.rayon_km), titre,
      'Vous êtes à moins de ' || trim(to_char(r.rayon_km, 'FM990D9'), '.,') || ' km du retrait : le premier qui touche « Commande reçue » la garde.');
    if n > 0 then return n; end if;
  end if;

  -- Personne non plus : à tous les livreurs de BIZZOO. Cascade
  -- éteinte : à ceux qui pouvaient la prendre, d'un coup, comme avant.
  update public.courses_cascade x set etape = k.etape, tous = true, prochaine = null
   where x.commande_id = commande;
  return public.alerter_course(commande,
    case when coalesce(r.actif, true) then public.tous_livreurs_course(commande)
         else public.candidats_course(commande) end, titre);
end $$;
revoke all on function public.avancer_cascade(text) from public, anon, authenticated;

create or replace function public.course_a_prendre(commande text)
returns int
language plpgsql stable security definer set search_path = public as $$
declare c record;
begin
  select c0.etat, c0.paye_le into c from public.commandes c0 where c0.id = commande;
  if not found or c.etat <> 'payee' then return 0; end if;
  if not exists (select 1 from public.commande_lignes l
                  where l.commande_id = commande and l.etat <> 'annulee') then
    return 0;
  end if;
  if exists (select 1 from public.commande_lignes l
              where l.commande_id = commande and l.etat <> 'annulee'
                and (l.livreur_id is not null or l.etat in ('en_livraison', 'remise'))) then
    return -1;
  end if;
  if c.paye_le is null or c.paye_le <= now() - interval '7 days' then return 0; end if;
  return 1;
end $$;
revoke all on function public.course_a_prendre(text) from public, anon, authenticated;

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

-- (3.70.0) Empruntées plus bas, recopiées telles quelles.
create or replace function public.lancer_cascade(commande text, reprise boolean default false)
returns int
language plpgsql security definer set search_path = public as $$
declare
  etat int;
  r    public.cascade_reglage%rowtype;
begin
  etat := public.course_a_prendre(commande);
  if etat <> 1 then return etat; end if;
  select * into r from public.cascade_reglage x where x.id = 1;
  if coalesce(r.actif, true) and not public.horloge_cascade() then
    -- Sans la tâche des 5 secondes, la cascade resterait au premier : à
    -- tous d'un coup, comme avant.
    r.actif := false;
  end if;
  if reprise then
    -- Les demandes du tour d'avant ne valent plus : la course repart du
    -- plus proche, et chacun la retrouvera à son tour.
    update public.notifications n set lue_le = coalesce(n.lue_le, now())
     where n.commande_id = commande and n.type = 'course_proposee';
  end if;
  insert into public.courses_cascade as k (commande_id, ordre, etape, tous, alertes, prochaine, lancee_le, reprise)
  values (commande,
          case when r.actif is not false
               then public.plus_proches_course(commande, coalesce(r.rangs, 3)) else '{}' end,
          0, false, '{}', null, now(), coalesce(reprise, false))
  on conflict (commande_id) do update
     set ordre = excluded.ordre, etape = 0, tous = false, rayon = false, alertes = '{}',
         prochaine = null, lancee_le = now(), reprise = excluded.reprise;
  return public.avancer_cascade(commande);
end $$;
revoke all on function public.lancer_cascade(text, boolean) from public, anon, authenticated;

-- (3.70.0) Empruntées plus bas, recopiées telles quelles.
create or replace function public.reproposer_course(commande text)
returns int
language plpgsql security definer set search_path = public as $$
begin
  -- (3.70.0) Comme au paiement : la cascade repart du plus proche (ceux
  -- qui l'ont refusée exceptés), puis à tous les livreurs de BIZZOO.
  return public.lancer_cascade(commande, true);
end $$;
revoke all on function public.reproposer_course(text) from public, anon, authenticated;

-- Emprunté par les fonctions plus bas (3.64.0), recopié tel quel.
create or replace function public.boutique_du_compte() returns text
language sql stable security definer set search_path = public as $$
  select boutique_id from public.profils
   where id = auth.uid() and actif and public.role_courant() is not null;
$$;

-- Emprunté par les fonctions plus bas (3.64.0), recopié tel quel.
create or replace function public.boutique_ouverte(o jsonb, moment timestamptz default now())
returns boolean
language sql stable set search_path = public as $$
  with ici as (select (moment at time zone 'Africa/Porto-Novo') as t)
  select case
    when o is null then true
    else coalesce((
      select jsonb_typeof(o -> j.jour) = 'object'
         and to_char(ici.t, 'HH24:MI') >= (o -> j.jour ->> 'de')
         and to_char(ici.t, 'HH24:MI') <  (o -> j.jour ->> 'a')
        from ici, lateral (select (array['lun', 'mar', 'mer', 'jeu', 'ven', 'sam', 'dim'])
                                    [extract(isodow from ici.t)::int] as jour) j), false)
  end;
$$;
grant execute on function public.ouvertures_valides(jsonb) to anon, authenticated;
grant execute on function public.boutique_ouverte(jsonb, timestamptz) to anon, authenticated;

-- Emprunté par les fonctions plus bas (3.64.0), recopié tel quel.
create or replace function public.code_normalise(brut text) returns text
language sql immutable as $$
  select left(regexp_replace(upper(coalesce(brut, '')), '[^A-Z0-9]', '', 'g'), 24);
$$;

-- Emprunté par les fonctions plus bas (3.64.0), recopié tel quel.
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
revoke all on function public.commande_total(text) from public, anon, authenticated;

-- Emprunté par les fonctions plus bas (3.64.0), recopié tel quel.
create or replace function public.compte_exige() returns boolean
language sql stable security definer set search_path = public as $$
  select coalesce((select r.compte_obligatoire from public.reglages r where r.id = 1), false);
$$;
revoke all on function public.compte_exige() from public, anon, authenticated;
grant execute on function public.compte_exige() to anon, authenticated;

-- Emprunté par les fonctions plus bas (3.64.0), recopié tel quel.
create or replace function public.equipe_de(cible text) returns uuid[]
language sql stable security definer set search_path = public as $$
  select coalesce(array_agg(p.id), '{}'::uuid[])
    from public.profils p
   where p.actif and cible is not null and p.boutique_id = cible
     and p.role in ('administrateur', 'moderateur');
$$;

-- Emprunté par les fonctions plus bas (3.64.0), recopié tel quel.
create or replace function public.est_compte_enseigne() returns boolean
language sql stable security definer set search_path = public as $$
  select coalesce((
    select p.role in ('administrateur', 'moderateur') and p.boutique_id is null
      from public.profils p
     where p.id = auth.uid() and p.actif), false)
     and public.role_courant() is not null;
$$;

-- Emprunté par les fonctions plus bas (3.64.0), recopié tel quel.
create or replace function public.est_equipe() returns boolean
language sql stable security definer set search_path = public as $$
  select coalesce(public.role_courant() in
    ('superadministrateur', 'administrateur', 'moderateur'), false);
$$;

-- Emprunté par les fonctions plus bas (3.64.0), recopié tel quel.
create or replace function public.est_livreur() returns boolean
language sql stable security definer set search_path = public as $$
  select coalesce(public.role_courant() = 'livreur', false);
$$;

-- Emprunté par les fonctions plus bas (3.64.0), recopié tel quel.
create or replace function public.est_revendeur() returns boolean
language sql stable security definer set search_path = public as $$
  select exists (select 1 from public.clients c
                  where c.id = auth.uid() and c.revendeur_etat = 'validee');
$$;
revoke all on function public.est_revendeur() from public, anon, authenticated;
grant execute on function public.est_revendeur() to authenticated;

-- Emprunté par les fonctions plus bas (3.64.0), recopié tel quel.
create or replace function public.les_superadmins() returns uuid[]
language sql stable security definer set search_path = public as $$
  select coalesce(array_agg(p.id), '{}'::uuid[])
    from public.profils p
   where p.actif and p.role = 'superadministrateur';
$$;

-- Emprunté par les fonctions plus bas (3.64.0), recopié tel quel.
create or replace function public.montant_lisible(n numeric, devise text default 'FCFA')
returns text
language sql immutable set search_path = public as $$
  select replace(to_char(coalesce(n, 0), 'FM999,999,999,990'), ',', ' ') || ' ' || coalesce(nullif(devise, ''), 'FCFA');
$$;
revoke all on function public.montant_lisible(numeric, text) from public, anon, authenticated;

-- Emprunté par les fonctions plus bas (3.64.0), recopié tel quel.
create or replace function public.nom_du_compte() returns text
language sql stable security definer set search_path = public as $$
  select coalesce((select coalesce(nullif(p.nom, ''), nullif(p.email, ''), 'l''équipe')
                     from public.profils p where p.id = auth.uid()), '');
$$;
revoke all on function public.nom_du_compte() from public, anon, authenticated;

-- Emprunté par les fonctions plus bas (3.64.0), recopié tel quel.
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

-- Emprunté par les fonctions plus bas (3.64.0), recopié tel quel.
create or replace function public.ouvertures_valides(o jsonb) returns boolean
language sql immutable set search_path = public as $$
  select jsonb_typeof(o) = 'object'
     and not exists (select 1 from jsonb_object_keys(o) k
                      where k not in ('lun', 'mar', 'mer', 'jeu', 'ven', 'sam', 'dim'))
     and not exists (
       select 1 from jsonb_each(o) j
        where jsonb_typeof(j.value) not in ('null', 'object')
           or (jsonb_typeof(j.value) = 'object' and not (
                length(coalesce(j.value ->> 'de', '')) = 5
            and (j.value ->> 'de') ~ '^([01][0-9]|2[0-3]):[0-5][0-9]'
            and length(coalesce(j.value ->> 'a', '')) = 5
            and ((j.value ->> 'a') ~ '^([01][0-9]|2[0-3]):[0-5][0-9]' or (j.value ->> 'a') = '24:00')
            and (j.value ->> 'de') < (j.value ->> 'a'))))
     and exists (select 1 from jsonb_each(o) j where jsonb_typeof(j.value) = 'object');
$$;

-- Emprunté par les fonctions plus bas (3.64.0), recopié tel quel.
create or replace function public.peut_agir_sur(cible text) returns boolean
language sql stable security definer set search_path = public as $$
  select public.est_super()
      or public.est_compte_enseigne()
      or (public.est_equipe() and cible is not null
          and cible = public.boutique_du_compte());
$$;

-- Emprunté par les fonctions plus bas (3.64.0), recopié tel quel.
create or replace function public.remise_du_code(
  brut text, sous_total bigint, marge bigint,
  qui uuid default null, tel text default '')
returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare
  c       public.codes_promo%rowtype;
  cle     text := public.code_normalise(brut);
  brute   bigint;
  plafond bigint := greatest(0, coalesce(marge, 0));
  combien int;
  -- PAS « numero » : « commandes » a une colonne de ce nom, et
  -- PostgreSQL refuserait la requête plus bas — « column reference
  -- numero is ambiguous ».
  tel_net text := left(regexp_replace(coalesce(tel, ''), '\D', '', 'g'), 20);
  refus   constant text := 'Ce code n''existe pas, ou n''est plus valable.';
begin
  if cle = '' then
    return jsonb_build_object('ok', false, 'remise', 0, 'raison', refus);
  end if;
  -- UN REVENDEUR A DÉJÀ SA REMISE : il achète au prix BIZZOO, sur tout le
  -- catalogue. Un code s'y ajouterait, et sortirait une seconde fois de
  -- la même marge. La caisse passe alors la commande sans le code.
  if qui is not null and exists (select 1 from public.clients r
                                 where r.id = qui and r.revendeur_etat = 'validee') then
    return jsonb_build_object('ok', false, 'remise', 0,
      'raison', 'Votre compte revendeur achète déjà au prix BIZZOO : les codes promo ne s''y ajoutent pas.');
  end if;
  select * into c from public.codes_promo where code = cle;
  -- MÊME RÉPONSE pour « inconnu » et « fermé ». Distinguer les deux
  -- dirait à qui essaie des codes au hasard lesquels ont existé.
  if not found or not c.actif then
    return jsonb_build_object('ok', false, 'remise', 0, 'raison', refus);
  end if;
  if c.fin is not null and c.fin < current_date then
    return jsonb_build_object('ok', false, 'remise', 0,
      'raison', 'Ce code a expiré le ' || to_char(c.fin, 'DD/MM/YYYY') || '.');
  end if;
  if coalesce(sous_total, 0) < c.minimum then
    return jsonb_build_object('ok', false, 'remise', 0,
      'raison', 'Ce code s''applique à partir de ' || c.minimum::text || '.');
  end if;

  -- LES UTILISATIONS SE COMPTENT SUR LES COMMANDES PAYÉES. Compter les
  -- paniers déposés laisserait des commandes jamais réglées manger le
  -- quota, et refuserait le code à de vrais clients. Le risque inverse
  -- — quelques remises de plus si beaucoup paient en même temps — coûte
  -- bien moins cher qu'un client refusé à tort.
  if c.maximum > 0 then
    select count(*) into combien from public.commandes o
     where o.code_promo = cle and o.etat = 'payee';
    if combien >= c.maximum then
      return jsonb_build_object('ok', false, 'remise', 0,
        'raison', 'Ce code a atteint son nombre d''utilisations.');
    end if;
  end if;

  -- LE PROPRIÉTAIRE D'UN CODE NE S'EN SERT PAS : il toucherait une
  -- commission sur ses propres achats.
  if c.parrain is not null and qui is not null and qui = c.parrain then
    return jsonb_build_object('ok', false, 'remise', 0,
      'raison', 'C''est votre code : il sert à vos clients, pas à vous.');
  end if;

  -- « Une seule fois par client ». Un compte se reconnaît à son
  -- identifiant ; un visiteur sans compte, à son seul numéro — on le dit
  -- franchement plutôt que de laisser croire à une identification qui
  -- n'existe pas.
  if c.une_par_client and (qui is not null or tel_net <> '') then
    if exists (select 1 from public.commandes o
                where o.code_promo = cle and o.etat = 'payee'
                  and ((qui is not null and o.client_id = qui)
                       or (tel_net <> '' and o.client_tel = tel_net))) then
      return jsonb_build_object('ok', false, 'remise', 0,
        'raison', 'Vous avez déjà utilisé ce code.');
    end if;
  end if;

  brute := case when c.mode = 'montant' then round(c.valeur)::bigint
                else round(coalesce(sous_total, 0) * least(100, greatest(0, c.valeur)) / 100)::bigint end;
  brute := greatest(0, least(brute, greatest(0, coalesce(sous_total, 0))));

  -- LE PLAFOND. La boutique touche son prix BIZZOO en entier : la
  -- remise ne peut pas dépasser ce que l'enseigne gagne sur cette
  -- commande. On rabote sans rien dire de plus que le montant obtenu —
  -- la marge de l'enseigne ne regarde pas le client.
  if brute > plafond then brute := plafond; end if;

  -- UN CODE DE PARTICULIER VAUT MÊME SANS REMISE : il porte la commission
  -- de son propriétaire, et la commande doit le garder.
  if brute <= 0 and c.parrain is null then
    return jsonb_build_object('ok', false, 'remise', 0,
      'raison', 'Ce code ne s''applique pas à ce panier.');
  end if;
  return jsonb_build_object('ok', true, 'remise', brute, 'raison', '');
end $$;
revoke all on function public.remise_du_code(text, bigint, bigint, uuid, text)
  from public, anon, authenticated;

-- ---------- Le calcul ----------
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

-- ---------- Ce que personne n'écrit à la main ----------
create or replace function public.commande_a_l_ecriture() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  new.etat := 'a_payer';
  new.transaction_id := '';
  new.transaction_annoncee := '';
  new.confirme_par := '';
  new.remarque := '';
  new.annonce_le := null;
  new.paye_le := null;
  -- L'acompte se pose APRÈS les lignes, par « creer_commande » : il se
  -- calcule sur un total que la base n'a pas encore. Rien ne l'apporte
  -- de dehors, pas plus que l'argent versé.
  new.taux_acompte := null;
  new.acompte := null;
  new.parts := null;
  new.verse := null;
  -- Les frais de livraison aussi : « creer_commande » les pose, d'après
  -- les réglages de l'enseigne. Le téléphone n'en décide pas.
  new.frais_livraison := 0;
  new.livraison := null;
  new.revendeur := public.est_revendeur();
  if coalesce(new.numero, '') = '' then
    new.numero := 'BZ-' || lpad(nextval('public.commandes_numero')::text, 6, '0');
  end if;
  return new;
end $$;

create or replace function public.commande_verrous() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  -- La base écrit pour elle-même : le total qui suit ses lignes, la
  -- monnaie posée à la création. Ces drapeaux n'existent que le temps de
  -- l'appel — ils ne s'attrapent pas depuis PostgREST.
  if coalesce(current_setting('bizzoo.interne', true), '') = 'oui' then
    return new;
  end if;
  if coalesce(current_setting('bizzoo.paiement', true), '') = 'oui' then
    return new;   -- l'agrégateur, ou l'enseigne qui se porte garante
  end if;

  if not public.est_equipe() then
    raise exception 'Seule l''équipe suit une commande';
  end if;

  -- L'équipe suit la commande, elle ne la réécrit pas.
  if new.total is distinct from old.total
  or new.client_nom is distinct from old.client_nom
  or new.client_tel is distinct from old.client_tel
  or new.client_adresse is distinct from old.client_adresse
  -- À qui appartient cette commande. La réattribuer, c'est offrir à
  -- quelqu'un l'historique, les avis et le SAV d'un autre.
  or new.client_id is distinct from old.client_id
  or new.compte_supprime is distinct from old.compte_supprime
  -- Et sous quel régime de prix elle est partie : la basculer après
  -- coup, c'est réécrire ce que la boutique a touché.
  or new.revendeur is distinct from old.revendeur
  or new.transaction_id is distinct from old.transaction_id
  or new.transaction_annoncee is distinct from old.transaction_annoncee
  -- La référence de l'agrégateur est ce avec quoi notre serveur ira lui
  -- demander si le versement a abouti. La laisser réécrire, c'est
  -- laisser désigner quel versement répond pour quelle commande.
  or new.fournisseur_ref is distinct from old.fournisseur_ref
  or new.tentative_le is distinct from old.tentative_le
  or new.confirme_par is distinct from old.confirme_par
  -- L'acompte et ce qui a été versé. Les réécrire, c'est changer ce que
  -- le livreur va réclamer à la porte du client.
  or new.taux_acompte is distinct from old.taux_acompte
  or new.acompte is distinct from old.acompte
  or new.parts is distinct from old.parts
  or new.verse is distinct from old.verse
  or new.frais_livraison is distinct from old.frais_livraison
  -- (3.64.0) La distance, le véhicule et le tarif : ce que le livreur
  -- touchera.
  or new.livraison is distinct from old.livraison
  or new.paye_le is distinct from old.paye_le then
    raise exception 'Le montant et le paiement d''une commande ne se réécrivent pas';
  end if;

  -- Et surtout : elle n'invente pas un encaissement.
  if new.etat = 'payee' and old.etat <> 'payee' then
    raise exception 'Seul l''agrégateur de paiement déclare un paiement';
  end if;
  if old.etat = 'payee' and new.etat not in ('payee', 'annulee') then
    raise exception 'Une commande payée ne peut être qu''annulée';
  end if;
  return new;
end $$;

-- ---------- Le solde des livreurs ----------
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

create table if not exists public.livreurs_reception (
  livreur_id uuid primary key references public.profils(id) on delete cascade,
  tel        text not null default '',
  reseau     text not null default '' check (reseau in ('', 'MTN', 'MOOV', 'CELTIIS')),
  titulaire  text not null default '',
  maj_le     timestamptz not null default now()
);
alter table public.livreurs_reception enable row level security;
revoke all on public.livreurs_reception from anon, authenticated;

create table if not exists public.reversements_livreurs (
  id          bigserial primary key,
  livreur_id  uuid references public.profils(id) on delete set null,
  nom_livreur text not null default '',
  montant     bigint not null check (montant > 0),
  tel         text not null default '',
  reseau      text not null default '',
  titulaire   text not null default '',
  etat        text not null default 'en_attente' check (etat in ('en_attente', 'valide', 'refuse')),
  demande_le  timestamptz not null default now(),
  decide_par  text not null default '',
  decide_le   timestamptz,
  reference   text not null default '',
  motif       text not null default ''
);
create index if not exists reversements_livreurs_livreur on public.reversements_livreurs(livreur_id, demande_le desc);
create index if not exists reversements_livreurs_attente on public.reversements_livreurs(demande_le) where etat = 'en_attente';
alter table public.reversements_livreurs enable row level security;
revoke all on public.reversements_livreurs from anon, authenticated;
revoke all on sequence public.reversements_livreurs_id_seq from anon, authenticated;

-- Ce que le livreur gagne sur une commande : figé s'il est crédité, sinon
-- au taux du jour.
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

-- Créditer le livreur d'une commande remise en entier. Rejouable : une
-- seule ligne par commande.
create or replace function public.crediter_livreur(cible text) returns bigint
language plpgsql security definer set search_path = public as $$
declare
  c       public.commandes%rowtype;
  qui     uuid;
  t       int;
  part    numeric;
  gain    bigint;
  combien int;
begin
  select * into c from public.commandes where id = cible;
  if not found or c.etat <> 'payee' then return 0; end if;
  select coalesce(p.taux_livreur, 80) into t from public.paiement p where p.id = 1;
  -- Un compte livreur supprimé depuis n'a plus de solde : on le saute.
  for qui in select distinct l.livreur_id from public.commande_lignes l
              join public.profils p on p.id = l.livreur_id
              where l.commande_id = cible and l.etat = 'remise' loop
    if exists (select 1 from public.commande_lignes l
                where l.commande_id = cible and l.livreur_id = qui
                  and l.etat not in ('remise', 'annulee')) then
      continue;
    end if;
    part := public.part_frais_livreur(cible, qui);
    if coalesce(part, 0) <= 0 then continue; end if;
    gain := floor(part * coalesce(t, 80) / 100.0)::bigint;
    insert into public.gains_livreurs (commande_id, livreur_id, frais, taux, montant)
    values (cible, qui, part::bigint, coalesce(t, 80), gain)
    on conflict (commande_id, livreur_id) do nothing;
    get diagnostics combien = row_count;
    -- Un rattrapage prévient une fois par livreur, pas une fois par course.
    if combien > 0 and coalesce(current_setting('bizzoo.rattrapage', true), '') <> 'oui' then
      perform public.notifier(array[qui], 'gain_livraison',
        'Course payée : + ' || public.montant_lisible(gain, c.devise),
        'Commande ' || coalesce(c.numero, '') || ' remise — ' || public.montant_lisible(gain, c.devise) ||
          ' ajoutés à votre solde.',
        '#/gains', cible, null, false);
    end if;
  end loop;
  return coalesce((select sum(g.montant) from public.gains_livreurs g where g.commande_id = cible), 0)::bigint;
end $$;
revoke all on function public.crediter_livreur(text) from public, anon, authenticated;

-- À la remise de la dernière ligne, le livreur est crédité. Une panne ici
-- ne bloque jamais la remise : le solde se rattrape en rejouant
-- « crediter_livreur ».
create or replace function public.ligne_remise_credite() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if new.etat = 'remise' and old.etat is distinct from 'remise' then
    begin
      perform public.crediter_livreur(new.commande_id);
    exception when others then
      raise warning 'crediter_livreur(%) : %', new.commande_id, sqlerrm;
    end;
  end if;
  return null;
end $$;
drop trigger if exists lignes_creditent_livreur on public.commande_lignes;
create trigger lignes_creditent_livreur
  after update of etat on public.commande_lignes
  for each row execute function public.ligne_remise_credite();

-- Le solde d'un livreur : le sien, ou celui de n'importe lequel pour le
-- superadministrateur.
create or replace function public.solde_livreur(cible uuid default null)
returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare
  qui uuid := coalesce(cible, auth.uid());
  gagne bigint; a_venir bigint; reverse bigint; attente bigint; t int;
  r public.livreurs_reception%rowtype;
begin
  if qui is null or not ((qui = auth.uid() and public.est_livreur()) or public.est_super()) then
    raise exception 'Ce solde n''est pas le vôtre.';
  end if;
  select coalesce(sum(g.montant), 0) into gagne from public.gains_livreurs g where g.livreur_id = qui;
  select coalesce(p.taux_livreur, 80) into t from public.paiement p where p.id = 1;
  select coalesce(sum(floor(public.part_frais_livreur(c.id, qui) * coalesce(t, 80) / 100.0)), 0)::bigint
    into a_venir
    from public.commandes c
   where c.etat = 'payee' and coalesce(c.frais_livraison, 0) > 0
     and not exists (select 1 from public.gains_livreurs g where g.commande_id = c.id and g.livreur_id = qui)
     and exists (select 1 from public.commande_lignes l
                  where l.commande_id = c.id and l.livreur_id = qui
                    and l.etat in ('nouvelle', 'vue', 'preparee', 'en_livraison'));
  select coalesce(sum(v.montant) filter (where v.etat = 'valide'), 0),
         coalesce(sum(v.montant) filter (where v.etat = 'en_attente'), 0)
    into reverse, attente
    from public.reversements_livreurs v where v.livreur_id = qui;
  select * into r from public.livreurs_reception where livreur_id = qui;
  return jsonb_build_object(
    'gagne', gagne, 'a_venir', a_venir, 'reverse', reverse, 'en_attente', attente,
    'disponible', greatest(0, gagne - reverse - attente),
    'taux', coalesce(t, 80), 'devise', 'FCFA',
    'reception', case when r.livreur_id is null or r.tel = '' then null
                      else jsonb_build_object('tel', r.tel, 'reseau', r.reseau, 'titulaire', r.titulaire,
                                              'maj_le', r.maj_le) end,
    'courses', coalesce((select jsonb_agg(jsonb_build_object(
                  'commande_id', g.commande_id, 'numero', c.numero, 'frais', g.frais,
                  'taux', g.taux, 'montant', g.montant, 'credite_le', g.credite_le,
                  'vehicule', c.livraison ->> 'vehicule',
                  'distance_km', c.livraison -> 'distance_km') order by g.credite_le desc)
                 from (select * from public.gains_livreurs x where x.livreur_id = qui
                        order by x.credite_le desc limit 50) g
                 join public.commandes c on c.id = g.commande_id), '[]'::jsonb));
end $$;
revoke all on function public.solde_livreur(uuid) from public, anon;
grant execute on function public.solde_livreur(uuid) to authenticated;

-- SON NUMÉRO DE RÉCEPTION : le livreur le règle lui-même ; BIZZOO est
-- prévenu de chaque changement — c'est par là qu'on détournerait ses gains.
create or replace function public.regler_reception_livreur(tel text, reseau text, titulaire text default '')
returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  moi      uuid := auth.uid();
  national text := regexp_replace(coalesce(tel, ''), '\D', '', 'g');
  res      text := upper(coalesce(reseau, ''));
begin
  if moi is null or not public.est_livreur() then
    raise exception 'Seul un livreur règle son numéro de réception.';
  end if;
  national := regexp_replace(national, '^229', '');
  if length(national) = 8 then national := '01' || national; end if;
  if length(national) <> 10 or national !~ '^01[0-9]+' then
    raise exception 'Ce numéro n''a pas la forme d''un numéro béninois : dix chiffres commençant par 01.'
      using errcode = 'P0001';
  end if;
  if res not in ('MTN', 'MOOV', 'CELTIIS') then
    raise exception 'Choisissez le réseau du numéro : MTN, Moov ou Celtiis.' using errcode = 'P0001';
  end if;
  insert into public.livreurs_reception (livreur_id, tel, reseau, titulaire, maj_le)
  values (moi, national, res, left(trim(coalesce(titulaire, '')), 80), now())
  on conflict (livreur_id) do update
     set tel = excluded.tel, reseau = excluded.reseau, titulaire = excluded.titulaire, maj_le = now();
  perform public.notifier(public.les_superadmins(), 'reception_reglee',
    'Numéro de réception d''un livreur — ' || public.nom_du_compte(),
    public.nom_du_compte() || ' a réglé son numéro de réception : ' || res || ' ' || national ||
      coalesce(' (' || nullif(trim(coalesce(titulaire, '')), '') || ')', '') || '.',
    -- (3.73.0) Sa fiche, où ce numéro se lit — pas les reversements, où
    -- l'on tombait sur la demande d'un autre.
    '#/livreurs/' || moi, null, null, false);
  return jsonb_build_object('tel', national, 'reseau', res);
end $$;
revoke all on function public.regler_reception_livreur(text, text, text) from public, anon;
grant execute on function public.regler_reception_livreur(text, text, text) to authenticated;

-- (3.81.0) La liste des commandes d'une demande, que la notification nomme.
alter table public.reversements_livreurs add column if not exists operations jsonb;
create or replace function public.demander_reversement_livreur(montant bigint)
returns bigint
language plpgsql security definer set search_path = public as $$
declare
  moi   uuid := auth.uid();
  solde jsonb;
  r     public.livreurs_reception%rowtype;
  qui   text := public.nom_du_compte();
  nouv  bigint;
  ops   jsonb;
begin
  if moi is null or not public.est_livreur() then
    raise exception 'Seul un livreur demande le reversement de ses gains.';
  end if;
  -- Une demande à la fois : on la tranche avant la suivante.
  perform 1 from public.profils p where p.id = moi for update;
  select * into r from public.livreurs_reception where livreur_id = moi;
  if r.livreur_id is null or r.tel = '' then
    raise exception 'Réglez d''abord le numéro qui recevra vos gains.' using errcode = 'P0001';
  end if;
  if coalesce(montant, 0) <= 0 then
    raise exception 'Indiquez le montant à reverser.' using errcode = 'P0001';
  end if;
  solde := public.solde_livreur(moi);
  if montant > (solde ->> 'disponible')::bigint then
    raise exception 'Votre solde disponible est de % : vous ne pouvez pas demander plus.',
      public.montant_lisible((solde ->> 'disponible')::bigint, 'FCFA') using errcode = 'P0001';
  end if;
  -- (3.81.0) Tout le solde, ou des commandes entières (« demander_reversement_commandes »).
  if nullif(current_setting('bizzoo.reversement_commandes', true), '') is null
     and montant <> (solde ->> 'disponible')::bigint then
    raise exception 'Demandez tout votre solde (%), ou choisissez des commandes entières.',
      public.montant_lisible((solde ->> 'disponible')::bigint, 'FCFA') using errcode = 'P0001';
  end if;
  insert into public.reversements_livreurs (livreur_id, nom_livreur, montant, tel, reseau, titulaire)
  values (moi, qui, montant, r.tel, r.reseau, r.titulaire)
  returning id, operations into nouv, ops;
  perform public.notifier(public.les_superadmins(), 'reversement_demande',
    'Reversement demandé par un livreur : ' || public.montant_lisible(montant, 'FCFA'),
    qui || ' — à envoyer sur ' || r.reseau || ' ' || r.tel ||
      coalesce(' (' || nullif(r.titulaire, '') || ')', '') || '.'
      -- (3.81.0) Les commandes de la demande.
      || case when public.numeros_operations(ops) <> '' then E'\nCommandes : ' || public.numeros_operations(ops) else '' end,
    -- (3.73.0) La touche ouvre CETTE demande.
    '#/reversements/livreur-' || nouv, null, null, true);
  return nouv;
end $$;
revoke all on function public.demander_reversement_livreur(bigint) from public, anon;
grant execute on function public.demander_reversement_livreur(bigint) to authenticated;

-- La liste : le livreur, les siennes ; le superadministrateur, toutes.
create or replace function public.reversements_livreurs_liste()
returns table (id bigint, livreur_id uuid, nom_livreur text, montant bigint, tel text, reseau text,
               titulaire text, etat text, demande_le timestamptz, decide_par text,
               decide_le timestamptz, reference text, motif text)
language plpgsql stable security definer set search_path = public as $$
declare moi uuid := auth.uid();
begin
  -- (3.73.0) Le CEO et la comptabilité aussi (BIZZOO Personnel).
  if moi is null or not (public.est_super() or public.rh_reversements_acces() or public.est_livreur()) then return; end if;
  return query
    select v.id, v.livreur_id, v.nom_livreur, v.montant, v.tel, v.reseau, v.titulaire, v.etat,
           v.demande_le, v.decide_par, v.decide_le, v.reference, v.motif
      from public.reversements_livreurs v
     where public.est_super() or public.rh_reversements_acces() or v.livreur_id = moi
     order by (v.etat = 'en_attente') desc, v.demande_le desc
     limit 200;
end $$;
revoke all on function public.reversements_livreurs_liste() from public, anon;
grant execute on function public.reversements_livreurs_liste() to authenticated;

create or replace function public.decider_reversement_livreur(cible bigint, accord boolean,
  reference text default '', motif text default '')
returns text
language plpgsql security definer set search_path = public as $$
declare
  v   public.reversements_livreurs%rowtype;
  ref text := left(trim(coalesce(reference, '')), 60);
  pourquoi text := left(trim(coalesce(motif, '')), 300);
begin
  -- (3.73.0) Le superadministrateur, et dans BIZZOO Personnel le CEO et la
  -- comptabilité (rh_reversements_acces).
  if not (public.est_super() or public.rh_reversements_acces()) then
    raise exception 'Seuls le superadministrateur, le CEO et la comptabilité valident un reversement.';
  end if;
  select * into v from public.reversements_livreurs where id = cible for update;
  if not found then raise exception 'Demande introuvable.'; end if;
  if v.etat <> 'en_attente' then
    raise exception 'Cette demande est déjà tranchée.' using errcode = 'P0001';
  end if;
  if accord and length(ref) < 4 then
    raise exception 'Notez la référence de la transaction envoyée.' using errcode = 'P0001';
  end if;
  update public.reversements_livreurs
     set etat = case when accord then 'valide' else 'refuse' end,
         decide_par = public.decideur_reversement(), decide_le = now(),
         reference = case when accord then ref else '' end, motif = pourquoi
   where id = cible;
  perform public.notifier(array[v.livreur_id], 'reversement_decide',
    case when accord then 'Gains envoyés : ' || public.montant_lisible(v.montant, 'FCFA')
         else 'Reversement refusé : ' || public.montant_lisible(v.montant, 'FCFA') end,
    case when accord then 'Envoyé sur ' || v.reseau || ' ' || v.tel || ' — référence ' || ref || '.'
         else 'BIZZOO a refusé la demande' || coalesce(' : « ' || nullif(pourquoi, '') || ' »', '') ||
              '. Le montant revient à votre solde.' end,
    '#/gains', null, null, true);
  return case when accord then 'valide' else 'refuse' end;
end $$;
revoke all on function public.decider_reversement_livreur(bigint, boolean, text, text) from public, anon;
grant execute on function public.decider_reversement_livreur(bigint, boolean, text, text) to authenticated;

-- ---------- La commande ----------
drop function if exists public.creer_commande(jsonb, jsonb);
drop function if exists public.creer_commande(jsonb, jsonb, text);
drop function if exists public.creer_commande(jsonb, jsonb, text, boolean);
drop function if exists public.creer_commande(jsonb, jsonb, text, boolean, boolean);
create or replace function public.creer_commande(
  client jsonb, articles jsonb, code text default '',
  avec_acompte boolean default false, avec_frais boolean default false,
  destination jsonb default null)
returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  -- (3.64.0) La livraison au kilomètre : en service dès que le point
  -- BIZZOO est réglé.
  au_km    boolean := public.livraison_active();
  devis    jsonb;
  frais_km bigint := 0;
  nouvelle text := 'cmd_' || replace(gen_random_uuid()::text, '-', '');
  article  jsonb;
  qte      int;
  p        public.produits%rowtype;
  devises  text[];
  sortie   jsonb;
  moi      uuid := auth.uid();
  equipe   boolean := false;   -- connecté, mais pas avec un compte client
  sous_total bigint;
  marge    bigint;
  verdict  jsonb;
  manque   record;
  taux     int;
  les_parts jsonb;
  manquant  bigint;
  -- (3.68.0) Les frais SAISIS par l'équipe pour une commande prise sur
  -- WhatsApp (« faire_livrer ») : ils remplacent le calcul à la distance.
  -- Les deux drapeaux ne s'attrapent pas depuis PostgREST.
  saisis   bigint := case when coalesce(current_setting('bizzoo.hors_appli', true), '') = 'oui'
                          then nullif(current_setting('bizzoo.frais_saisis', true), '')::bigint end;
  vehic    text;
begin
  -- (4.9.0) La limite de demandes (supabase/securite-visiteurs.sql).
  if public.trop_de_demandes('creer_commande') then
    raise exception 'Trop de demandes en peu de temps. Patientez quelques minutes, puis réessayez.'
      using errcode = 'P0001';
  end if;
  -- Des frais saisis valent une livraison « au kilomètre » sans kilomètre :
  -- un seul frais pour la commande, un seul livreur, payé en ligne — et le
  -- livreur en touche sa part comme d'habitude.
  if saisis is not null then au_km := true; end if;
  if articles is null or jsonb_typeof(articles) <> 'array'
     or jsonb_array_length(articles) = 0 then
    raise exception 'Votre panier est vide.';
  end if;
  if jsonb_array_length(articles) > 40 then
    raise exception 'Un panier ne peut pas dépasser 40 articles différents.';
  end if;
  if coalesce(trim(client ->> 'tel'), '') = '' then
    raise exception 'Un numéro de téléphone est nécessaire pour vous joindre.';
  end if;
  -- (3.64.0) LA POSITION DU CLIENT EST OBLIGATOIRE quand la livraison se
  -- compte au kilomètre : sans elle, pas de distance, donc pas de frais.
  -- Une application d'avant ne l'envoie pas — on lui dit quoi faire.
  if au_km and saisis is null then
    if destination is null or jsonb_typeof(destination) <> 'object'
       or (destination ->> 'latitude') is null or (destination ->> 'longitude') is null then
      if coalesce(avec_frais, false) and destination is null then
        raise exception 'Mettez BIZZOO à jour pour commander : les frais de livraison se calculent désormais selon votre position.'
          using errcode = 'P0001';
      end if;
      raise exception 'Indiquez où livrer : touchez « Utiliser ma position ».' using errcode = 'P0001';
    end if;
  end if;

  -- Un compte de l'équipe ne passe pas commande pour lui-même : il agirait
  -- avec les droits d'une boutique sur une commande qui lui appartient.
  --
  -- (3.63.0) UN COMPTE SANS FICHE N'EST PAS UN COMPTE D'ÉQUIPE. Avant,
  -- tout compte connecté sans ligne « clients » était ramené à
  -- « personne » : la commande naissait sans compte, et son auteur ne la
  -- retrouvait nulle part — ni étapes, ni livreur, ni « J'ai bien
  -- reçu ». La fiche manque pourtant pour de bonnes raisons (un compte
  -- créé hors de l'application, une écriture retardée) : on la pose ici,
  -- avec ce que le client vient de donner, et la commande reste la
  -- sienne. Seul un VRAI compte d'équipe est écarté — une fiche d'équipe
  -- EN ATTENTE ne vaut aucun droit, et « compte_unique » l'efface en
  -- posant la fiche client, comme le fait l'application.
  if moi is not null and not exists (select 1 from public.clients c where c.id = moi) then
    -- (« eq », pas « p » : « p » est déjà la variable de la boucle des
    -- produits, et PostgreSQL ne saurait pas lequel des deux on désigne.)
    if exists (select 1 from public.profils eq
                where eq.id = moi and (eq.actif or eq.role <> 'moderateur')) then
      moi    := null;
      equipe := true;
    else
      begin
        insert into public.clients (id, nom, tel, indicatif, adresse)
        values (moi,
                left(coalesce(trim(client ->> 'nom'), ''), 120),
                left(regexp_replace(coalesce(client ->> 'tel', ''), '\D', '', 'g'), 20),
                left(coalesce(nullif(trim(client ->> 'indicatif'), ''), '229'), 6),
                left(coalesce(trim(client ->> 'adresse'), ''), 300))
        on conflict (id) do nothing;
      exception when others then
        -- Un verrou a refusé la fiche (un compte d'équipe apparu entre-temps,
        -- par exemple) : la commande part sans compte, comme avant — mais
        -- elle part.
        moi    := null;
        equipe := true;
      end;
    end if;
  end if;

  -- ---------- Le compte, quand l'enseigne l'exige ----------
  -- Tant que l'interrupteur est éteint, rien ne change : on commande sans
  -- compte, comme depuis le premier jour. Allumé, c'est ICI que la porte
  -- se ferme — dans la base, pas à l'écran. Un écran qui cache un bouton
  -- ne ferme rien : il suffit d'appeler la fonction directement.
  --
  -- Deux refus, parce que ce ne sont pas deux mêmes situations. Le
  -- visiteur n'a pas de compte : on lui dit d'en ouvrir un. Le vendeur en
  -- a un — mais c'est un compte de l'équipe, et on vient de le ramener à
  -- « personne » deux lignes plus haut. Lui répondre « connectez-vous »
  -- alors qu'il EST connecté lui ferait chercher longtemps.
  -- (3.68.0) Une commande prise sur WhatsApp, que l'équipe saisit pour le
  -- client (« faire_livrer ») : le client n'est pas là pour se connecter.
  -- Le drapeau ne s'attrape pas depuis PostgREST — seule « faire_livrer »,
  -- qui vérifie qui l'appelle, le pose.
  if moi is null and public.compte_exige()
     and coalesce(current_setting('bizzoo.hors_appli', true), '') <> 'oui' then
    if equipe then
      raise exception 'Ce compte est un compte de l''équipe BIZZOO, pas un compte client. Pour commander, ouvrez un compte client et connectez-vous avec.';
    end if;
    raise exception 'Il faut un compte BIZZOO pour commander. Sa création prend une minute, et c''est lui qui vous rendra cette commande depuis n''importe quel téléphone.';
  end if;

  perform set_config('bizzoo.interne', 'oui', true);

  insert into public.commandes
    (id, client_id, client_nom, client_tel, client_indicatif, client_adresse, note)
  values (
    nouvelle,
    moi,
    left(coalesce(trim(client ->> 'nom'), ''), 120),
    left(regexp_replace(coalesce(client ->> 'tel', ''), '\D', '', 'g'), 20),
    left(coalesce(nullif(trim(client ->> 'indicatif'), ''), '229'), 6),
    left(coalesce(trim(client ->> 'adresse'), ''), 300),
    left(coalesce(trim(client ->> 'note'), ''), 500));

  -- ---------- Les frais de livraison ----------
  -- AVANT les lignes : chaque ligne posée recalcule le total, qui les
  -- compte. Le montant est celui des réglages du jour, figé sur la
  -- commande.
  --
  -- UNE APPLICATION D'AVANT NE LES DEMANDE PAS, et n'en paie donc pas :
  -- elle ne saurait pas les montrer, et le client paierait un montant
  -- qu'on ne lui a jamais annoncé.
  -- (Le drapeau « interne » est déjà posé pour l'insertion, plus haut.)
  -- (3.59.0) Ils se posent désormais APRÈS les lignes, boutique par
  -- boutique : voir « Les conditions de chaque boutique », plus bas.

  for article in select * from jsonb_array_elements(articles) loop
    qte := greatest(1, least(99, coalesce((article ->> 'quantite')::int, 1)));
    select * into p from public.produits where id = article ->> 'produit_id';
    if not found then
      raise exception 'Un des produits de votre panier n''existe plus.';
    end if;
    -- (3.59.0) Un produit masqué ne se commande plus.
    if coalesce(p.masque, false) then
      raise exception '« % » n''est plus disponible : retirez-le du panier.', p.nom;
    end if;
    -- (3.80.0) Ni un produit que son vendeur a mis « Non disponible ».
    if coalesce((to_jsonb(p) ->> 'en_pause')::boolean, false) then
      raise exception '« % » n''est pas disponible pour le moment : retirez-le du panier pour commander le reste.', p.nom
        using errcode = 'P0001';
    end if;
    if coalesce(p.stock, 0) <= 0 and not coalesce(p.sur_commande, false)
       and (p.appro_le is null or p.appro_le < current_date) then
      raise exception '« % » n''est plus disponible : retirez-le du panier.', p.nom;
    end if;
    -- UNE BOUTIQUE FERMÉE NE REÇOIT PAS DE COMMANDE (3.59.0) : fermée par
    -- son interrupteur, ou en dehors de ses heures d'ouverture.
    if exists (select 1 from public.boutiques b
                where b.id = p.boutique_id
                  and (not b.actif or not public.boutique_ouverte(b.ouvertures))) then
      raise exception 'La boutique « % » est fermée en ce moment : « % » se commandera à sa réouverture.',
        (select b.nom from public.boutiques b where b.id = p.boutique_id), p.nom
        using errcode = 'P0001';
    end if;
    -- (3.78.0) NI UN VENDEUR FERMÉ : dans une boutique à vendeurs multiples,
    -- chaque vendeur a ses jours et heures.
    if public.point_retrait_produit(p.id) like 'v:%'
       and not public.vendeur_ouvert(substr(public.point_retrait_produit(p.id), 3)::uuid) then
      raise exception '« % » est vendu par « % », fermé en ce moment : il se commandera à sa réouverture.',
        p.nom, coalesce((select coalesce(nullif(btrim(vl.nom), ''), nullif(btrim(v.nom), ''), 'son vendeur')
                           from public.profils v left join public.vendeurs_lieux vl on vl.vendeur_id = v.id
                          where v.id::text = substr(public.point_retrait_produit(p.id), 3)), 'son vendeur')
        using errcode = 'P0001';
    end if;
    devises := devises || coalesce(nullif((
      select b.devise from public.boutiques b where b.id = p.boutique_id), ''), 'FCFA');
    -- (3.80.0) Ses accompagnements choisis : la base les relit et en fait le
    -- prix (« lignes_zz_accompagnements »), le panier n'en dit que les
    -- quantités.
    insert into public.commande_lignes (id, commande_id, produit_id, quantite, accompagnements)
    values ('lig_' || replace(gen_random_uuid()::text, '-', ''), nouvelle, p.id, qte,
            case when jsonb_typeof(article -> 'accompagnements') = 'array'
                 then article -> 'accompagnements' else '[]'::jsonb end);
  end loop;

  -- LA QUANTITÉ TIENT DANS LE STOCK. Refuser un produit à zéro ne
  -- suffisait pas : dix pièces demandées quand il en restait trois
  -- passaient, et la boutique découvrait après le paiement qu'elle ne
  -- pourrait pas servir. On compte PAR PRODUIT, pas par ligne : deux
  -- lignes du même article ne font pas deux stocks. Un produit « sur
  -- commande » ou en approvisionnement n'a pas de plafond — la boutique
  -- le fait venir, c'est ce qu'elle annonce.
  --
  -- Ce contrôle ne RÉSERVE rien : entre la commande et le paiement, un
  -- autre client peut prendre les dernières pièces. C'est le paiement
  -- qui décompte, et il sait quoi faire s'il n'en reste plus assez
  -- (« commande_stock », plus bas).
  -- « pr » et non « p » : « p » est déjà la variable de la boucle, et
  -- PostgreSQL ne saurait pas lequel des deux on désigne.
  select pr.nom, greatest(coalesce(pr.stock, 0), 0) as reste
    into manque
    from public.commande_lignes l
    join public.produits pr on pr.id = l.produit_id
   where l.commande_id = nouvelle
     and not coalesce(pr.sur_commande, false)
     and (pr.appro_le is null or pr.appro_le < current_date)
   group by pr.id, pr.nom, pr.stock
  having sum(l.quantite) > greatest(coalesce(pr.stock, 0), 0)
   order by pr.nom
   limit 1;
  if found then
    raise exception 'Plus que % en stock pour « % » : réduisez la quantité dans votre panier.',
      manque.reste, manque.nom;
  end if;

  if (select count(distinct d) from unnest(devises) d) > 1 then
    raise exception 'Ces produits ne se paient pas dans la même monnaie : commandez boutique par boutique.';
  end if;
  update public.commandes set devise = coalesce(devises[1], 'FCFA') where id = nouvelle;

  -- ---------- Le code promo ----------
  -- APRÈS les lignes, et c'est obligatoire : la remise est bornée par la
  -- marge de l'enseigne, qui ne se connaît qu'une fois les prix et les
  -- prix BIZZOO figés sur les lignes. La calculer avant reviendrait à la
  -- deviner.
  --
  -- Un code refusé ne fait PAS échouer la commande : le panier est bon,
  -- c'est le code qui ne vaut rien. Refuser la vente parce qu'une
  -- promotion a expiré serait perdre un client pour une ristourne.
  if coalesce(trim(code), '') <> '' then
    select coalesce(sum(l.prix * l.quantite), 0),
           coalesce(sum(greatest(0, l.prix - l.prix_bizzoo) * l.quantite), 0)
      into sous_total, marge
      from public.commande_lignes l where l.commande_id = nouvelle;

    verdict := public.remise_du_code(code, sous_total, marge, moi,
      left(regexp_replace(coalesce(client ->> 'tel', ''), '\D', '', 'g'), 20));

    if (verdict ->> 'ok')::boolean then
      perform set_config('bizzoo.interne', 'oui', true);
      update public.commandes
         set code_promo = public.code_normalise(code),
             remise = (verdict ->> 'remise')::bigint
       where id = nouvelle;
      perform set_config('bizzoo.interne', '', true);
      -- Le total suit la remise. Même fonction que le déclencheur des
      -- lignes : une seule règle, un seul endroit.
      perform public.commande_total(nouvelle);
    end if;
  end if;

  -- ---------- L'acompte ----------
  -- APRÈS le code promo : l'acompte se prend sur ce que le client doit
  -- vraiment, remise déduite. Le taux est celui du jour, figé sur la
  -- commande.
  --
  -- UNE APPLICATION D'AVANT NE DEMANDE RIEN. Elle fait payer le total et
  -- dit « Payée » une fois le versement reçu : sa commande se règle donc
  -- en entier, comme elle l'annonce au client. Lui faire payer un acompte
  -- sans qu'elle sache le dire laisserait croire au client qu'il ne doit
  -- plus rien, et le livreur arriverait avec une somme à réclamer.
  --
  -- 100 francs au moins, l'encaissement minimum chez FeexPay, et jamais
  -- plus que le total.
  -- ---------- Les conditions de chaque boutique (3.59.0) ----------
  -- CHAQUE BOUTIQUE A SES FRAIS ET SON ACOMPTE. Sa part, c'est ce que
  -- valent ses articles, remise déduite au prorata, plus ses frais ;
  -- elle se paie en entier à la commande (« total ») ou par son taux
  -- d'acompte — le reste à la livraison, à son livreur.
  --
  -- UNE APPLICATION D'AVANT ne demande ni frais ni acompte : elle fait
  -- tout payer, et n'a pas de frais à annoncer. On ne change rien pour
  -- elle.
  -- ---------- La livraison au kilomètre (3.64.0) ----------
  -- UN SEUL FRAIS POUR LA COMMANDE, du point BIZZOO jusqu'au client, au
  -- tarif du véhicule : le tricycle dès qu'UN produit l'exige. Les frais
  -- de chaque boutique ne comptent plus. Ils se paient EN LIGNE, avec
  -- l'acompte : c'est BIZZOO qui les détient, et qui en doit sa part au
  -- livreur (« gains_livreurs »).
  if au_km then
    vehic := case when exists (select 1 from public.commande_lignes l
                                 join public.produits pr on pr.id = l.produit_id
                                where l.commande_id = nouvelle and pr.vehicule = 'tricycle')
                  then 'tricycle' else 'moto' end;
    if saisis is not null then
      -- (3.68.0) Les frais décidés par qui a pris la commande ; la position,
      -- si on l'a, pour que le livreur trouve le client.
      devis := jsonb_build_object('vehicule', vehic, 'distance_km', null, 'frais', greatest(0, saisis),
                 'saisie', true) ||
               case when destination is not null and jsonb_typeof(destination) = 'object'
                         and (destination ->> 'latitude') is not null and (destination ->> 'longitude') is not null
                    then jsonb_build_object('destination', jsonb_build_object(
                           'latitude', round((destination ->> 'latitude')::numeric, 6),
                           'longitude', round((destination ->> 'longitude')::numeric, 6)))
                    else '{}'::jsonb end;
    else
      -- (3.74.0) La tournée : de boutique en boutique, puis au client, dans
      -- l'ordre le plus court, plus le supplément de chaque boutique.
      -- (3.78.0) Un arrêt par lieu de retrait : chaque vendeur d'une
      -- boutique multivendeur, chaque autre boutique.
      devis := public.devis_tournee(
        public.points_commande(nouvelle),
        (destination ->> 'latitude')::double precision,
        (destination ->> 'longitude')::double precision, vehic);
    end if;
    frais_km := coalesce((devis ->> 'frais')::bigint, 0);
    perform set_config('bizzoo.interne', 'oui', true);
    update public.commandes set frais_livraison = frais_km, livraison = devis where id = nouvelle;
    perform public.commande_total(nouvelle);
    perform set_config('bizzoo.interne', '', true);
  end if;

  if au_km or coalesce(avec_acompte, false) or coalesce(avec_frais, false) then
    perform set_config('bizzoo.interne', 'oui', true);
    if coalesce(avec_frais, false) and not au_km then
      update public.commandes
         set frais_livraison = coalesce((
               select sum(greatest(0, b.frais_livraison))
                 from public.boutiques b
                where b.id in (select l.boutique_id from public.commande_lignes l
                                where l.commande_id = nouvelle)), 0)
       where id = nouvelle;
      perform public.commande_total(nouvelle);
      perform set_config('bizzoo.interne', 'oui', true);
    end if;
    with brut as (
      select l.boutique_id as bou, sum(l.prix * l.quantite)::numeric as montant
        from public.commande_lignes l
       where l.commande_id = nouvelle
       group by l.boutique_id
    ), tout as (
      select sum(montant) as s from brut
    ), chacune as (
      select br.bou,
             -- Au kilomètre, la part d'une boutique n'a plus de frais : ceux
             -- de la commande s'ajoutent à part, plus bas.
             case when coalesce(avec_frais, false) and not au_km
                  then greatest(0, b.frais_livraison) else 0 end as frais,
             case when coalesce(avec_acompte, false) and b.mode_paiement = 'acompte'
                  then b.taux_acompte else 100 end as taux,
             greatest(0, round(br.montant - coalesce(c.remise, 0) * br.montant / nullif(t.s, 0))) as net
        from brut br
        join public.boutiques b on b.id = br.bou
        cross join tout t
        cross join (select remise from public.commandes where id = nouvelle) c
    )
    select jsonb_object_agg(x.bou, jsonb_build_object(
             'frais', x.frais, 'taux', x.taux, 'du', x.net + x.frais,
             'acompte', least(x.net + x.frais, ceil((x.net + x.frais) * x.taux / 100.0)::bigint)))
      into les_parts
      from chacune x;

    -- 100 francs au moins en ligne, l'encaissement minimum chez FeexPay :
    -- le manque va à la plus grosse part.
    select greatest(0, least(c.total, 100) - coalesce((
             select sum((v ->> 'acompte')::bigint) from jsonb_each(les_parts) e(k, v)), 0) - frais_km)
      into manquant
      from public.commandes c where c.id = nouvelle;
    if manquant > 0 and les_parts is not null then
      select jsonb_set(les_parts, array[k, 'acompte'],
               to_jsonb(least((v ->> 'du')::bigint, (v ->> 'acompte')::bigint + manquant)))
        into les_parts
        from jsonb_each(les_parts) e(k, v)
       order by (v ->> 'du')::bigint desc limit 1;
    end if;

    -- (3.64.0) Au kilomètre, l'acompte, c'est celui des boutiques PLUS les
    -- frais de livraison, payés en entier en ligne.
    update public.commandes c
       set parts = les_parts,
           acompte = least(c.total, coalesce((
                       select sum((v ->> 'acompte')::bigint) from jsonb_each(les_parts) e(k, v)), c.total)
                       + frais_km),
           -- Le taux affiché : ce que représente l'acompte du total.
           taux_acompte = case when c.total <= 0 then 100
                               else least(100, greatest(1, round(100.0 * least(c.total, coalesce((
                                 select sum((v ->> 'acompte')::bigint) from jsonb_each(les_parts) e(k, v)),
                                 c.total) + frais_km) / c.total)))::int end
     where c.id = nouvelle;
    perform set_config('bizzoo.interne', '', true);
  else
    perform set_config('bizzoo.interne', 'oui', true);
    update public.commandes c
       set taux_acompte = 100,
           acompte = c.total
     where c.id = nouvelle;
    perform set_config('bizzoo.interne', '', true);
  end if;

  select jsonb_build_object(
    'id', c.id, 'numero', c.numero, 'total', c.total, 'devise', c.devise,
    'etat', c.etat,
    /* Ce que le code a retiré, et lequel. Le récapitulatif doit pouvoir
       le dire : un client qui a tapé un code et ne le voit nulle part
       croit qu'il n'a pas été pris. */
    'code_promo', c.code_promo, 'remise', c.remise,
    /* Les frais de livraison, à part : le récapitulatif les montre sur
       leur propre ligne. */
    'frais_livraison', c.frais_livraison,
    /* (3.64.0) Le véhicule, la distance, les kilomètres facturés. */
    'livraison', c.livraison,
    /* Ce qui se paie maintenant, et ce qui restera pour la livraison. */
    'taux_acompte', c.taux_acompte, 'acompte', c.acompte,
    'reste', greatest(0, c.total - c.acompte),
    'parts', c.parts,
    'boutiques', coalesce((
      select jsonb_agg(jsonb_build_object(
               'id', g.boutique_id,
               'nom', coalesce((select b.nom from public.boutiques b where b.id = g.boutique_id), ''),
               'whatsapp', coalesce((select b.whatsapp from public.boutiques b where b.id = g.boutique_id), ''),
               'indicatif', coalesce((select b.indicatif from public.boutiques b where b.id = g.boutique_id), '229'),
               'montant', g.montant,
               /* Ce que CETTE boutique encaissera à la livraison. */
               'a_encaisser', coalesce((select r.a_encaisser
                                          from public.restes_par_boutique(c.id) r
                                         where r.boutique_id is not distinct from g.boutique_id), 0),
               'lignes', g.lignes) order by g.montant desc)
        from (select l.boutique_id,
                     sum(l.prix * l.quantite) as montant,
                     jsonb_agg(jsonb_build_object('nom', l.nom, 'code', l.code,
                       'reference', l.reference, 'prix', l.prix,
                       /* L'identifiant du produit voyage avec la ligne :
                          c'est par lui que le SAV désignera l'article
                          qui pose problème. Le prix BIZZOO, lui, ne sort
                          toujours pas. */
                       'produit_id', l.produit_id,
                       'quantite', l.quantite) order by l.nom) as lignes
                from public.commande_lignes l
               where l.commande_id = c.id
               group by l.boutique_id) g), '[]'::jsonb))
    into sortie
    from public.commandes c where c.id = nouvelle;
  return sortie;
end $$;
revoke all on function public.creer_commande(jsonb, jsonb, text, boolean, boolean, jsonb) from public;
grant execute on function public.creer_commande(jsonb, jsonb, text, boolean, boolean, jsonb) to anon, authenticated;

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

create or replace function public.suivre_commande(cible text, tel text)
returns jsonb
language plpgsql security definer set search_path = public as $$
declare c public.commandes%rowtype;
begin
  -- (4.9.0) La limite de demandes (supabase/securite-visiteurs.sql).
  if public.trop_de_demandes('suivre_commande') then
    raise exception 'Trop de demandes en peu de temps. Patientez quelques minutes, puis réessayez.'
      using errcode = 'P0001';
  end if;
  select * into c from public.commandes
   where id = cible
     and not compte_supprime
     and client_tel = regexp_replace(coalesce(tel, ''), '\D', '', 'g');
  if not found then return null; end if;
  return jsonb_build_object(
    'numero', c.numero, 'etat', c.etat, 'total', c.total, 'devise', c.devise,
    'paye_le', c.paye_le, 'remarque', c.remarque,
    'frais_livraison', c.frais_livraison,
    -- (3.64.0) Le véhicule et la distance de la livraison.
    'livraison', c.livraison,
    -- L'acompte, ce qui a été versé, et ce qui reste à payer à la
    -- livraison, boutique par boutique. Une commande d'avant l'acompte
    -- se payait en entier : son acompte est son total.
    'taux_acompte', coalesce(c.taux_acompte, 100),
    'acompte', coalesce(c.acompte, c.total),
    'verse', c.verse,
    'reste', (select coalesce(sum(r.a_encaisser), 0)
                from public.restes_par_boutique(c.id) r),
    'restes', (select coalesce(jsonb_object_agg(r.boutique_id, r.a_encaisser), '{}'::jsonb)
                 from public.restes_par_boutique(c.id) r
                where r.boutique_id is not null),
    -- (3.59.0) Ce que le client a payé au livreur, boutique par boutique,
    -- d'après la déclaration du livreur — et s'il l'a contesté.
    'encaissements', (select coalesce(jsonb_object_agg(x.boutique_id, jsonb_build_object(
                         'montant', x.montant, 'mode', x.mode, 'encaisse_le', x.encaisse_le,
                         'livreur', coalesce(nullif(p.nom, ''), ''),
                         'conteste', x.conteste_le is not null)), '{}'::jsonb)
                        from public.encaissements x
                        left join public.profils p on p.id = x.livreur_id
                       where x.commande_id = c.id),
    'paye_livraison', (select coalesce(sum(x.montant), 0) from public.encaissements x
                        where x.commande_id = c.id),
    -- (3.63.0) OÙ EN EST CHAQUE BOUTIQUE, pour qui suit sa commande par
    -- son numéro : l'étape la MOINS avancée de ses lignes (une ligne
    -- annulée ne retient rien), et si le client a tout confirmé. Sans
    -- compte, c'était le seul morceau du suivi qui manquait — les lignes
    -- ne se lisent qu'avec un compte. La même règle que l'application
    -- applique aux commandes d'un compte.
    'etats', (select coalesce(jsonb_object_agg(e.boutique_id,
                       jsonb_build_object('etat', e.etat, 'confirme', e.confirme)), '{}'::jsonb)
                from (select l.boutique_id,
                             (array_agg(l.etat order by array_position(
                                array['nouvelle', 'vue', 'preparee', 'en_livraison', 'remise',
                                      'annulee'], l.etat)))[1] as etat,
                             bool_and(l.confirme_le is not null) as confirme
                        from public.commande_lignes l
                       where l.commande_id = c.id
                       group by l.boutique_id) e));
end $$;
revoke all on function public.suivre_commande(text, text) from public;
grant execute on function public.suivre_commande(text, text) to anon, authenticated;

-- (3.70.0) Lue par « fiche_course » / « faire_livrer » plus bas.
alter table public.commandes add column if not exists lieu_retrait text not null default '';

-- ---------- Les courses ----------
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

create or replace function public.fiche_demande(commande text)
returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare
  f        jsonb;
  b        text;
  retraits jsonb := '[]';
  premiere jsonb;
  frais    numeric := 0;
  paye     numeric := 0;
  reste    numeric := 0;
begin
  -- (3.74.0) Les boutiques dans l'ordre de la tournée, quand la commande en
  -- a une : le livreur les lit dans l'ordre où il doit passer.
  for b in select x.boutique_id from (
             select distinct l.boutique_id from public.commande_lignes l
              where l.commande_id = commande and l.etat <> 'annulee' and l.boutique_id is not null) x
            order by (select e.o from public.commandes c,
                        jsonb_array_elements(case when jsonb_typeof(c.livraison -> 'tournee') = 'array'
                                                  then c.livraison -> 'tournee' else '[]'::jsonb end)
                          with ordinality e(v, o)
                       where c.id = commande and e.v ->> 'boutique_id' = x.boutique_id) nulls last,
                     x.boutique_id loop
    f := public.fiche_course(commande, b);
    if f is null then continue; end if;
    premiere := coalesce(premiere, f);
    retraits := retraits || jsonb_build_array((f -> 'retrait') ||
      jsonb_build_object('boutique_id', b, 'a_encaisser', f -> 'a_encaisser'));
    frais := frais + coalesce((f ->> 'frais')::numeric, 0);
    paye  := paye  + coalesce((f ->> 'deja_paye')::numeric, 0);
    reste := reste + coalesce((f ->> 'a_encaisser')::numeric, 0);
  end loop;
  if premiere is null then return null; end if;
  -- (3.64.0) Au kilomètre, les frais sont ceux de la commande, pas la
  -- somme de chaque boutique : chaque fiche les porte déjà en entier.
  if premiere -> 'trajet' is not null and jsonb_typeof(premiere -> 'trajet') = 'object' then
    frais := coalesce((premiere ->> 'frais')::numeric, 0);
  end if;
  return jsonb_build_object(
    'numero', premiere -> 'numero',
    'groupee', jsonb_array_length(retraits) > 1,
    'retraits', retraits,
    'lieu_retrait', coalesce(premiere -> 'lieu_retrait', '""'::jsonb),
    'livraison', premiere -> 'livraison',
    'devise', premiere -> 'devise',
    'trajet', premiere -> 'trajet',
    'gain', premiere -> 'gain',
    'frais', frais, 'deja_paye', paye, 'a_encaisser', reste);
end $$;
revoke all on function public.fiche_demande(text) from public, anon, authenticated;

create or replace function public.texte_demande(f jsonb)
returns text
language plpgsql stable set search_path = public as $$
declare
  r     jsonb;
  texte text := '';
begin
  if coalesce((f ->> 'groupee')::boolean, false) then
    texte := 'Livraison groupée : ' || jsonb_array_length(f -> 'retraits') || ' boutiques.' || E'\n';
  end if;
  for r in select * from jsonb_array_elements(f -> 'retraits') loop
    -- (4.16.1) Boutique multivendeur : chez le VENDEUR, pas à la boutique.
    texte := texte || coalesce((
      select string_agg('Récupérer : ' || (v ->> 'nom') || ' (' || (r ->> 'boutique') || ')' ||
               coalesce(nullif(' — ' || (v ->> 'adresse'), ' — '), '') ||
               coalesce(' — Tél. vendeur : +' || coalesce(nullif(v ->> 'indicatif', ''), '229') || ' ' ||
                        nullif(v ->> 'tel', ''), '') || E'\n', '' order by o)
        from jsonb_array_elements(case when jsonb_typeof(r -> 'vendeurs') = 'array' then r -> 'vendeurs'
                                       else '[]'::jsonb end) with ordinality x(v, o)), '');
    if coalesce(r -> 'vendeurs', '[]'::jsonb) = '[]'::jsonb or coalesce((r ->> 'aussi_boutique')::boolean, false) then
      texte := texte || 'Récupérer : ' || (r ->> 'boutique') ||
        coalesce(nullif(' — ' || (r ->> 'adresse'), ' — '), '') ||
        -- (3.70.0) Le numéro de la boutique, pour l'appeler s'il se perd.
        coalesce(' — Tél. boutique : +' || coalesce(nullif(r ->> 'indicatif', ''), '229') || ' ' ||
                 nullif(r ->> 'tel', ''), '') || E'\n';
    end if;
  end loop;
  -- (3.70.0) Ce que l'équipe a précisé en saisissant la commande.
  if coalesce(f ->> 'lieu_retrait', '') <> '' then
    texte := texte || 'Où récupérer : ' || (f ->> 'lieu_retrait') || E'\n';
  end if;
  -- (3.74.0) Le trajet à suivre, boutique après boutique, choisi par BIZZOO.
  if jsonb_typeof(f -> 'trajet' -> 'tournee') = 'array'
     and jsonb_array_length(f -> 'trajet' -> 'tournee') > 0 then
    texte := texte || 'Itinéraire : ' ||
      (select string_agg(coalesce(nullif(e ->> 'nom', ''), 'boutique'), ' → ' order by o)
         from jsonb_array_elements(f -> 'trajet' -> 'tournee') with ordinality x(e, o)) ||
      ' → client' || E'\n';
  end if;
  return texte ||
    'Livrer à : ' || coalesce(nullif(f -> 'livraison' ->> 'nom', ''), 'le client') ||
      coalesce(nullif(' — ' || (f -> 'livraison' ->> 'adresse'), ' — '), ' (adresse à demander)') || E'\n' ||
    'Destinataire : +' || (f -> 'livraison' ->> 'indicatif') || ' ' || (f -> 'livraison' ->> 'tel') || E'\n' ||
    -- (3.64.0) Le véhicule et la distance, puis ce qu'il y gagne.
    case when jsonb_typeof(f -> 'trajet') = 'object'
         then 'Véhicule : ' || case when f -> 'trajet' ->> 'vehicule' = 'tricycle' then 'tricycle' else 'moto' end ||
              -- (3.70.0) Sans distance (« Faire livrer » : frais saisis), pas
              -- de « — … km » : un NULL ici vidait TOUTE l'alerte.
              coalesce(' — ' || replace(f -> 'trajet' ->> 'distance_km', '.', ',') || ' km', '') || E'\n'
         else '' end ||
    'Frais de livraison : ' || public.montant_lisible((f ->> 'frais')::numeric, f ->> 'devise') || E'\n' ||
    case when (f ->> 'gain') is not null
         then 'Votre gain : ' || public.montant_lisible((f ->> 'gain')::numeric, f ->> 'devise') || E'\n' ||
              -- (3.74.0) Ce qui revient à BIZZOO, pour que tout soit clair.
              'Part BIZZOO : ' || public.montant_lisible(greatest(0, (f ->> 'frais')::numeric
                                   - (f ->> 'gain')::numeric), f ->> 'devise') || E'\n'
         else '' end ||
    'Déjà payé : ' || public.montant_lisible((f ->> 'deja_paye')::numeric, f ->> 'devise') || E'\n' ||
    case when (f ->> 'a_encaisser')::numeric > 0
         then 'À récupérer : ' || public.montant_lisible((f ->> 'a_encaisser')::numeric, f ->> 'devise')
         else 'Rien à récupérer : tout est payé.' end || E'\n' ||
    'Le premier qui touche « Commande reçue » prend la course.';
end $$;
revoke all on function public.texte_demande(jsonb) from public, anon, authenticated;

-- (BIZZOO Personnel) Le livreur bloqué : lu par la fonction qui suit.
alter table public.profils add column if not exists courses_bloquees boolean not null default false;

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

create or replace function public.assigner_livreur(
  commande text, boutique text, livreur uuid)
returns int
language plpgsql security definer set search_path = public as $$
declare
  combien  int;
  autres   int := 0;
  rang     text;
  bizzoo   boolean := false;
  numero   text;
  b        record;
  son_vehicule text;
  besoin   text;
  plusieurs boolean;
  au_km    boolean;
  bloque   boolean;
begin
  if not public.peut_agir_sur(boutique) then
    raise exception 'Cette commande ne concerne pas votre boutique';
  end if;
  -- (3.64.0) UN SEUL LIVREUR PAR COMMANDE AU KILOMÈTRE. Une telle
  -- commande de plusieurs boutiques se confie à un livreur de BIZZOO, qui
  -- les livre toutes ; et une commande en tricycle, à un livreur en
  -- tricycle. Les commandes d'avant (frais par boutique) gardent leur
  -- règle : un livreur par boutique.
  select c.livraison ->> 'vehicule', c.livraison is not null into besoin, au_km
    from public.commandes c where c.id = commande;
  au_km := coalesce(au_km, false);
  select au_km and count(distinct l.boutique_id) > 1 into plusieurs
    from public.commande_lignes l where l.commande_id = commande and l.etat <> 'annulee';

  -- « livreur » nul : on retire l'attribution. Une boutique doit pouvoir
  -- reprendre une course confiée par erreur.
  if livreur is not null then
    select p.role, (p.boutique_id is null), p.vehicule, p.courses_bloquees
      into rang, bizzoo, son_vehicule, bloque from public.profils p
     where p.id = livreur and p.actif
       and (public.est_super()
            or public.est_compte_enseigne()
            -- Le livreur de BIZZOO : aucune boutique, donc toutes.
            or p.boutique_id is null
            or p.boutique_id = public.boutique_du_compte());
    if rang is distinct from 'livreur' then
      raise exception 'Ce compte n''est pas un livreur de votre boutique ni de BIZZOO';
    end if;
    -- Bloqué par l'administration de BIZZOO : plus aucune course.
    if bloque then
      raise exception 'Ce livreur est bloqué par BIZZOO : il ne reçoit plus de course. Confiez-la à un autre.'
        using errcode = 'P0001';
    end if;
    if coalesce(plusieurs, false) and not coalesce(bizzoo, false) then
      raise exception 'Cette commande traverse plusieurs boutiques : confiez-la à un livreur de BIZZOO, qui les livre toutes.'
        using errcode = 'P0001';
    end if;
    if besoin = 'tricycle' and son_vehicule is distinct from 'tricycle' then
      raise exception 'Cette commande se livre en tricycle : confiez-la à un livreur en tricycle.'
        using errcode = 'P0001';
    end if;
    -- UN LIVREUR VALIDE SON COMPTE EN ENREGISTRANT SA POSITION. Tant
    -- qu'il ne l'a pas fait, on ne lui confie rien.
    if not exists (select 1 from public.positions_livreurs pl where pl.profil_id = livreur) then
      raise exception 'Ce livreur n''a pas encore validé son compte : il doit ouvrir BIZZOO Admin et enregistrer sa position.'
        using errcode = 'P0001';
    end if;
  end if;

  perform set_config('bizzoo.livraison', 'oui', true);
  update public.commande_lignes l
     set livreur_id = livreur,
         -- Un autre livreur doit accepter à son tour (3.59.0).
         recu_le = case when l.livreur_id is distinct from livreur then null else l.recu_le end
   where l.commande_id = commande
     -- (3.64.0) Au kilomètre, retirer le livreur le retire de toute la
     -- commande : une course, c'est la commande entière.
     and (l.boutique_id = boutique or (livreur is null and au_km))
     -- (3.59.0) En secours de la demande envoyée à tous les livreurs : la
     -- boutique peut confier dès le paiement, sans attendre le colis.
     and l.etat in ('nouvelle', 'vue', 'preparee', 'en_livraison')
     and exists (select 1 from public.commandes c where c.id = l.commande_id and c.etat = 'payee');
  get diagnostics combien = row_count;

  -- LE LIVREUR DE BIZZOO : les produits des autres boutiques aussi. Sans
  -- prendre une part déjà confiée au livreur d'une autre boutique —
  -- (3.64.0) sauf au kilomètre : un seul livreur par commande, il les
  -- prend toutes.
  if bizzoo and combien > 0 then
    update public.commande_lignes l
       set livreur_id = livreur, recu_le = null
     where l.commande_id = commande
       and l.boutique_id <> boutique
       and (l.livreur_id is null or (au_km and l.livreur_id is distinct from livreur))
       and l.etat in ('nouvelle', 'vue', 'preparee', 'en_livraison');
    get diagnostics autres = row_count;
  end if;
  perform set_config('bizzoo.livraison', '', true);

  if combien = 0 then
    raise exception 'Rien à confier ici : la commande n''est pas encore payée, ou elle est déjà livrée.';
  end if;

  -- Les autres boutiques le savent : un livreur BIZZOO passera chez elles.
  if autres > 0 then
    select c.numero into numero from public.commandes c where c.id = commande;
    for b in select distinct l.boutique_id as id from public.commande_lignes l
              where l.commande_id = commande and l.boutique_id <> boutique and l.livreur_id = livreur
    loop
      perform public.notifier(public.equipe_de(b.id), 'course_confiee',
        'Un livreur BIZZOO passe récupérer vos produits',
        'Commande ' || coalesce(numero, '') || ' — il livre toute la commande. Préparez le colis.',
        '#/commandes/' || commande, commande, b.id, true);
    end loop;
  end if;
  -- (3.70.0) Course reprise au livreur (« Confier » vide) : elle repart en
  -- cascade, du plus proche à tous (rien si une autre partie est portée).
  if livreur is null then
    perform public.reproposer_course(commande);
  end if;
  return combien + autres;
end $$;
revoke all on function public.assigner_livreur(text, text, uuid) from public, anon;
grant execute on function public.assigner_livreur(text, text, uuid) to authenticated;

