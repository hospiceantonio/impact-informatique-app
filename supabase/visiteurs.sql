-- =========================================================
-- BIZZOO 4.6.0 — Les visiteurs de la boutique : combien, combien de
-- temps, ce qu'ils regardent
--
--   La boutique (le site et l'application) dit à la base, sans nom ni
--   numéro : « une visite a commencé », « elle dure encore », « ce
--   produit a été ouvert », « un article est allé au panier », « une
--   commande a été payée ». L'administration et le site du personnel
--   lisent les totaux : visiteurs par jour, temps passé, produits et
--   boutiques les plus consultés.
--
--   AUCUNE DONNÉE PERSONNELLE. Le visiteur est un identifiant tiré au
--   hasard par son appareil ; il n'est relié ni à un compte, ni à un
--   numéro, ni à une adresse. Les deux tables sont fermées : personne
--   ne les lit, seules ces deux fonctions y passent.
--
-- À coller dans Supabase → SQL Editor → New query → Run. Relançable.
-- =========================================================

-- Une ligne par visite (une suite d'écrans sans demi-heure de pause).
-- (4.1.0) Empruntées plus bas, recopiées telles quelles.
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

create or replace function public.les_superadmins() returns uuid[]
language sql stable security definer set search_path = public as $$
  select coalesce(array_agg(p.id), '{}'::uuid[])
    from public.profils p
   where p.actif and p.role = 'superadministrateur';
$$;
revoke all on function public.les_superadmins()          from public, anon, authenticated;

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

create or replace function public.rh_est_ceo() returns boolean
language sql stable security definer set search_path = public as $$
  select exists (select 1 from public.rh_employes
                  where compte_id = auth.uid() and etat = 'actif' and ceo);
$$;


create or replace function public.rh_est_admin() returns boolean
language sql stable security definer set search_path = public as $$
  select exists (select 1 from public.rh_employes
                  where compte_id = auth.uid() and etat = 'actif' and (administration or ceo));
$$;


create table if not exists public.visites (
  session    text primary key,
  visiteur   text not null,
  jour       date not null,
  plateforme text not null default 'web',
  debut      timestamptz not null default now(),
  dernier    timestamptz not null default now(),
  ecrans     int not null default 0,
  panier     boolean not null default false,
  commande   boolean not null default false
);
create index if not exists visites_jour on public.visites (jour);
create index if not exists visites_visiteur on public.visites (visiteur);

-- Les fiches ouvertes, comptées par jour : un produit, une boutique.
create table if not exists public.visites_vues (
  jour  date not null,
  genre text not null check (genre in ('produit', 'boutique')),
  cible text not null,
  vues  int not null default 0,
  primary key (jour, genre, cible)
);

alter table public.visites enable row level security;
alter table public.visites_vues enable row level security;
revoke all on public.visites, public.visites_vues from public, anon, authenticated;

-- La boutique note. Tout visiteur l'appelle, connecté ou non : la
-- fonction ne rend rien, ne lit rien pour lui, et borne ce qu'elle
-- accepte — un identifiant mal formé, une visite de plus de douze
-- heures ou de plus de 500 écrans ne s'écrivent pas. Une fiche qui
-- n'existe pas ne se compte pas.
create or replace function public.noter_visite(
  le_visiteur text, la_session text, la_plateforme text,
  des_ecrans int, des_vues jsonb, au_panier boolean, a_commande boolean)
returns void
language plpgsql security definer set search_path = public as $$
declare
  aujourdhui date := (now() at time zone 'Africa/Porto-Novo')::date;
  p text := case when la_plateforme in ('web', 'android', 'ios') then la_plateforme else 'web' end;
  e int := greatest(0, least(coalesce(des_ecrans, 0), 20));
  deja int;
begin
  -- (4.9.0) Au-delà de la limite, la visite ne se note plus — sans
  -- erreur : la boutique ne doit rien en voir.
  if public.trop_de_demandes('noter_visite') then return; end if;
  if le_visiteur is null or la_session is null
     or le_visiteur ~ '[^a-z0-9]' or length(le_visiteur) not between 12 and 40
     or la_session ~ '[^a-z0-9]' or length(la_session) not between 12 and 40 then
    return;
  end if;
  insert into public.visites as v (session, visiteur, jour, plateforme, ecrans, panier, commande)
  values (la_session, le_visiteur, aujourdhui, p, e, coalesce(au_panier, false), coalesce(a_commande, false))
  on conflict (session) do update
    set dernier = now(),
        ecrans = least(v.ecrans + excluded.ecrans, 500),
        panier = v.panier or excluded.panier,
        commande = v.commande or excluded.commande
    where v.debut > now() - interval '12 hours' and v.visiteur = excluded.visiteur
  returning v.ecrans into deja;
  -- Rien d'écrit (visite trop vieille, ou d'un autre) : rien à compter.
  if deja is null or deja >= 500 then
    return;
  end if;
  if jsonb_typeof(des_vues) = 'array' then
    insert into public.visites_vues as w (jour, genre, cible, vues)
    select aujourdhui, x.genre, x.cible, count(*)::int
      from (select y ->> 'g' as genre, y ->> 'c' as cible
              from jsonb_array_elements(des_vues) with ordinality as t(y, n)
             where t.n <= 20) x
     where (x.genre = 'produit' and exists (select 1 from public.produits pr where pr.id = x.cible))
        or (x.genre = 'boutique' and exists (select 1 from public.boutiques b where b.id = x.cible))
     group by x.genre, x.cible
    on conflict (jour, genre, cible) do update set vues = w.vues + excluded.vues;
  end if;
end $$;
revoke all on function public.noter_visite(text, text, text, int, jsonb, boolean, boolean) from public;
grant execute on function public.noter_visite(text, text, text, int, jsonb, boolean, boolean) to anon, authenticated;

-- Les totaux : le superadministrateur (BIZZOO Admin), l'administration
-- et le CEO (site du personnel). Des nombres seulement.
create or replace function public.statistiques_visiteurs(depuis date default null, jusqu date default null)
returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare
  aujourdhui date := (now() at time zone 'Africa/Porto-Novo')::date;
  au_jour date := coalesce(jusqu, aujourdhui);
  du_jour date := coalesce(depuis, coalesce(jusqu, aujourdhui) - 29);
begin
  if auth.uid() is null or not (public.est_super() or public.rh_est_admin() or public.rh_est_ceo()) then
    raise exception 'Les statistiques des visiteurs sont réservées au superadministrateur et à l''administration.'
      using errcode = 'P0001';
  end if;
  if au_jour < du_jour then
    raise exception 'La fin de la période précède son début' using errcode = 'P0001';
  end if;
  if au_jour - du_jour > 1100 then
    raise exception 'Période trop longue : trois ans au plus' using errcode = 'P0001';
  end if;
  return jsonb_build_object(
    'periode', jsonb_build_object('depuis', du_jour, 'jusqu', au_jour),
    'total', (
      select jsonb_build_object(
        'visiteurs', count(distinct v.visiteur),
        'visites', count(*),
        -- Une visite compte trois heures au plus : un onglet oublié
        -- ouvert ne fait pas une visite d'une journée.
        'duree_moyenne_s', coalesce(round(avg(least(extract(epoch from v.dernier - v.debut), 10800)))::int, 0),
        'ecrans_moyens', coalesce(round(avg(v.ecrans)::numeric, 1), 0),
        'panier', count(*) filter (where v.panier),
        'commande', count(*) filter (where v.commande),
        'nouveaux', count(distinct v.visiteur) filter (where not exists (
          select 1 from public.visites a where a.visiteur = v.visiteur and a.jour < du_jour)))
      from public.visites v where v.jour between du_jour and au_jour),
    'jours', coalesce((
      select jsonb_agg(jsonb_build_object('jour', x.jour, 'visiteurs', x.visiteurs, 'visites', x.visites,
               'duree_moyenne_s', x.duree) order by x.jour)
        from (select v.jour, count(distinct v.visiteur) as visiteurs, count(*) as visites,
                     coalesce(round(avg(least(extract(epoch from v.dernier - v.debut), 10800)))::int, 0) as duree
                from public.visites v where v.jour between du_jour and au_jour group by v.jour) x), '[]'::jsonb),
    'plateformes', coalesce((
      select jsonb_object_agg(x.plateforme, x.n)
        from (select v.plateforme, count(*) as n from public.visites v
               where v.jour between du_jour and au_jour group by v.plateforme) x), '{}'::jsonb),
    'produits', coalesce((
      select jsonb_agg(jsonb_build_object('id', x.cible, 'nom', x.nom, 'boutique', x.boutique, 'vues', x.vues)
               order by x.vues desc, x.nom)
        from (select w.cible, pr.nom, coalesce(b.nom, '') as boutique, sum(w.vues)::int as vues
                from public.visites_vues w
                join public.produits pr on pr.id = w.cible
                left join public.boutiques b on b.id = pr.boutique_id
               where w.genre = 'produit' and w.jour between du_jour and au_jour
               group by w.cible, pr.nom, b.nom order by sum(w.vues) desc, pr.nom limit 30) x), '[]'::jsonb),
    'boutiques', coalesce((
      select jsonb_agg(jsonb_build_object('id', x.cible, 'nom', x.nom, 'vues', x.vues) order by x.vues desc, x.nom)
        from (select w.cible, b.nom, sum(w.vues)::int as vues
                from public.visites_vues w join public.boutiques b on b.id = w.cible
               where w.genre = 'boutique' and w.jour between du_jour and au_jour
               group by w.cible, b.nom order by sum(w.vues) desc, b.nom limit 30) x), '[]'::jsonb));
end $$;
revoke all on function public.statistiques_visiteurs(date, date) from public, anon;
grant execute on function public.statistiques_visiteurs(date, date) to authenticated;
