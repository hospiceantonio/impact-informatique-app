-- =========================================================
-- BIZZOO 4.16.0 — Les rappels selon ce que le visiteur regarde : panier
-- oublié, baisse de prix, recherche sans résultat ; et l'alerte « crédit
-- SMS épuisé » (supabase/relances-visiteurs.sql)
-- =========================================================
-- UN SECOND ACCORD, À PART. Accepter les offres (4.15.0) n'autorise pas à
-- retenir ce qu'on regarde : « gouts » se donne et se retire seul. Sans
-- lui, rien n'est noté. Le retirer efface tout, aussitôt.
--
-- LES PRIX ET LES STOCKS SONT CEUX DE LA BASE, jamais ceux du téléphone :
-- il dit seulement QUEL produit a été vu.
--
-- LA PROMESSE SE TIENT ICI, pas dans la fonction qui envoie : un rappel
-- par jour, trois par semaine, jamais entre 20 h et 8 h. « Me prévenir »
-- (retour en stock) n'y compte pas : il a été demandé.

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
create or replace function public.heure_de_prevenir(quand timestamptz default now()) returns boolean
language sql stable set search_path = public as $$
  select extract(hour from quand at time zone 'Africa/Porto-Novo') between 8 and 19;
$$;
revoke all on function public.heure_de_prevenir(timestamptz) from public, anon, authenticated;
-- Les tables de l'étape 1 (4.15.0), si elles manquent.
create table if not exists public.visiteurs_push (
  cle            text primary key check (cle ~ '\A[a-z0-9]{32,64}\Z'),
  canal          text not null check (canal in ('web', 'android')),
  adresse        text not null unique check (length(adresse) between 20 and 4096),
  p256dh         text not null default '' check (length(p256dh) <= 200),
  auth           text not null default '' check (length(auth) <= 100),
  langue         text not null default 'fr' check (langue in ('fr', 'en')),
  -- L'accord pour les offres et nouveautés, et quand il a été donné.
  bons_plans     boolean not null default false,
  bons_plans_le  timestamptz,
  cree_le        timestamptz not null default now(),
  vu_le          timestamptz not null default now()
);

-- « Me prévenir quand il revient. »
create table if not exists public.attentes_stock (
  id           bigserial primary key,
  visiteur     text not null references public.visiteurs_push(cle) on delete cascade,
  produit_id   text not null references public.produits(id) on delete cascade,
  cree_le      timestamptz not null default now(),
  prevenu_le   timestamptz,
  essais       int not null default 0,
  constraint attentes_stock_une unique (visiteur, produit_id)
);
create index if not exists attentes_stock_ouvertes
  on public.attentes_stock (produit_id) where prevenu_le is null;

alter table public.visiteurs_push enable row level security;
alter table public.attentes_stock enable row level security;
revoke all on public.visiteurs_push, public.attentes_stock from public, anon, authenticated;
create or replace function public.etat_visiteur(la_cle text) returns jsonb
language sql stable security definer set search_path = public as $$
  select jsonb_build_object(
    'bons_plans', v.bons_plans,
    'attentes', coalesce((select jsonb_agg(a.produit_id order by a.cree_le desc)
                            from public.attentes_stock a
                           where a.visiteur = v.cle and a.prevenu_le is null), '[]'::jsonb))
    from public.visiteurs_push v where v.cle = la_cle;
$$;
revoke all on function public.etat_visiteur(text) from public;
grant execute on function public.etat_visiteur(text) to anon, authenticated;

-- ---------- (4.16.0) 1. Ce qui est retenu ----------
alter table public.visiteurs_push add column if not exists gouts boolean not null default false;
alter table public.visiteurs_push add column if not exists gouts_le timestamptz;
-- Le dernier changement du panier ; vide : pas de panier.
alter table public.visiteurs_push add column if not exists panier_le timestamptz;

create table if not exists public.gouts_visiteurs (
  id          bigserial primary key,
  visiteur    text not null references public.visiteurs_push(cle) on delete cascade,
  genre       text not null check (genre in ('vu', 'panier', 'recherche')),
  quoi        text not null check (length(quoi) between 1 and 200), -- le produit, ou les mots cherchés
  produit_id  text references public.produits(id) on delete cascade,
  prix_vu     bigint,                                              -- le prix en base à ce moment-là
  vu_le       timestamptz not null default now(),
  constraint gouts_visiteurs_un unique (visiteur, genre, quoi)
);
create index if not exists gouts_visiteurs_produit on public.gouts_visiteurs (produit_id);

create table if not exists public.envois_visiteurs (
  id          bigserial primary key,
  visiteur    text not null references public.visiteurs_push(cle) on delete cascade,
  genre       text not null check (genre in ('panier', 'baisse', 'recherche')),
  produit_id  text references public.produits(id) on delete set null,
  quoi        text not null default '',
  prix        bigint,
  envoye_le   timestamptz not null default now(),
  rate        boolean not null default false   -- pas parti : ne compte pas, et on attend deux heures
);
create index if not exists envois_visiteurs_recents on public.envois_visiteurs (visiteur, envoye_le desc);

alter table public.gouts_visiteurs enable row level security;
alter table public.envois_visiteurs enable row level security;
revoke all on public.gouts_visiteurs, public.envois_visiteurs from public, anon, authenticated;
revoke all on sequence public.gouts_visiteurs_id_seq, public.envois_visiteurs_id_seq from public, anon, authenticated;

insert into public.debit_reglage (action, maxi, secondes, nom) values
  ('visiteur_gouts', 1500, 600, 'goûts d''un visiteur')
on conflict (action) do nothing;

-- ---------- (4.16.0) 2. Le choix ----------
create or replace function public.regler_gouts(la_cle text, veut_rappels boolean) returns jsonb
language plpgsql security definer set search_path = public as $$
begin
  if public.trop_de_demandes('visiteur_push') then
    raise exception 'Trop de demandes en peu de temps. Réessayez dans quelques minutes.' using errcode = 'P0001';
  end if;
  update public.visiteurs_push v
     set gouts = coalesce(veut_rappels, false),
         gouts_le = case when veut_rappels then coalesce(v.gouts_le, now()) end,
         panier_le = case when veut_rappels then v.panier_le end
   where v.cle = la_cle;
  if not coalesce(veut_rappels, false) then
    delete from public.gouts_visiteurs g where g.visiteur = la_cle;
  end if;
  return public.etat_visiteur(la_cle)
    || (select jsonb_build_object('gouts', v.gouts) from public.visiteurs_push v where v.cle = la_cle);
end $$;
revoke all on function public.regler_gouts(text, boolean) from public;
grant execute on function public.regler_gouts(text, boolean) to anon, authenticated;

-- ---------- (4.16.0) 3. Noter ----------
-- Sans accents ni majuscules : « Écran » et « ecran » se retrouvent. Les
-- majuscules accentuées à la main : « lower » les ignore selon la base.
create or replace function public.mots_simples(texte text) returns text
language sql immutable set search_path = public as $$
  select lower(translate(coalesce(texte, ''),
    'àâäáãåçéèêëíìîïñóòôöõúùûüýÿÀÂÄÁÃÅÇÉÈÊËÍÌÎÏÑÓÒÔÖÕÚÙÛÜÝŸ’',
    'aaaaaaceeeeiiiinooooouuuuyyaaaaaaceeeeiiiinooooouuuuyy'''));
$$;
revoke all on function public.mots_simples(text) from public, anon, authenticated;

-- « vu » : un produit ; « panier » : TOUT le panier du moment (vide : plus
-- de panier) ; « recherche » : des mots qui n'ont rien donné ; « achat » :
-- ces produits sont achetés, on n'en parle plus. Rend faux si rien n'est
-- noté, nul sans accord — jamais d'erreur : la visite ne doit pas en souffrir.
create or replace function public.noter_visiteur(la_cle text, le_genre text, les_quoi text[]) returns boolean
language plpgsql security definer set search_path = public as $$
declare
  liste text[] := coalesce(les_quoi, '{}');
  mots  text;
begin
  if coalesce(array_length(liste, 1), 0) > 60 then return false; end if;
  if public.trop_de_demandes('visiteur_gouts') then return false; end if;
  perform 1 from public.visiteurs_push v where v.cle = la_cle and v.gouts for update;
  if not found then return null; end if;      -- pas (ou plus) d'accord : l'appareil l'apprend

  if le_genre = 'vu' then
    insert into public.gouts_visiteurs as g (visiteur, genre, quoi, produit_id, prix_vu)
    select la_cle, 'vu', p.id, p.id, p.prix
      from public.produits p where p.id = any(liste) and not coalesce(p.masque, false)
    on conflict on constraint gouts_visiteurs_un do update set prix_vu = excluded.prix_vu, vu_le = now();
    delete from public.gouts_visiteurs g where g.id in
      (select x.id from public.gouts_visiteurs x where x.visiteur = la_cle and x.genre = 'vu'
        order by x.vu_le desc, x.id desc offset 60);
    return true;

  elsif le_genre = 'panier' then
    -- Le même panier redit ne repousse pas le rappel.
    if (select coalesce(array_agg(g.quoi order by g.quoi), '{}') from public.gouts_visiteurs g
         where g.visiteur = la_cle and g.genre = 'panier')
     = (select coalesce(array_agg(p.id order by p.id), '{}') from public.produits p
         where p.id = any(liste) and not coalesce(p.masque, false)) then
      return true;
    end if;
    delete from public.gouts_visiteurs g
     where g.visiteur = la_cle and g.genre = 'panier' and not (g.quoi = any(liste));
    insert into public.gouts_visiteurs (visiteur, genre, quoi, produit_id, prix_vu)
    select la_cle, 'panier', p.id, p.id, p.prix
      from public.produits p where p.id = any(liste) and not coalesce(p.masque, false)
    on conflict on constraint gouts_visiteurs_un do nothing;
    update public.visiteurs_push v
       set panier_le = case when exists (select 1 from public.gouts_visiteurs g
                                          where g.visiteur = la_cle and g.genre = 'panier') then now() end
     where v.cle = la_cle;
    return true;

  elsif le_genre = 'recherche' then
    mots := btrim(regexp_replace(public.mots_simples(liste[1]), '\s+', ' ', 'g'));
    -- Une adresse ou un numéro tapés là ne se gardent pas.
    if length(mots) not between 3 and 60 or mots ~ '@' or mots ~ '(\d[ .-]?){8,}' then return false; end if;
    insert into public.gouts_visiteurs as g (visiteur, genre, quoi) values (la_cle, 'recherche', mots)
    on conflict on constraint gouts_visiteurs_un do update set vu_le = now();
    delete from public.gouts_visiteurs g where g.id in
      (select x.id from public.gouts_visiteurs x where x.visiteur = la_cle and x.genre = 'recherche'
        order by x.vu_le desc, x.id desc offset 10);
    return true;

  elsif le_genre = 'achat' then
    delete from public.gouts_visiteurs g where g.visiteur = la_cle and g.produit_id = any(liste);
    update public.visiteurs_push v set panier_le = null
     where v.cle = la_cle and not exists (select 1 from public.gouts_visiteurs g
                                           where g.visiteur = la_cle and g.genre = 'panier');
    return true;
  end if;
  return false;
end $$;
revoke all on function public.noter_visiteur(text, text, text[]) from public;
grant execute on function public.noter_visiteur(text, text, text[]) to anon, authenticated;

-- ---------- (4.16.0) 4. Qui, et pour quoi ----------
-- Ce qu'on peut annoncer : on peut l'acheter maintenant.
create or replace function public.produits_annoncables() returns setof public.produits
language sql stable security definer set search_path = public as $$
  select p.* from public.produits p join public.boutiques b on b.id = p.boutique_id
   where (coalesce(p.stock, 0) > 0 or coalesce(p.sur_commande, false))
     and p.prix > 0
     and not coalesce(p.masque, false) and not coalesce(p.en_pause, false) and coalesce(b.actif, true)
     and (p.appro_le is null or p.appro_le < (now() at time zone 'Africa/Porto-Novo')::date);
$$;
revoke all on function public.produits_annoncables() from public, anon, authenticated;

-- UN SEUL RAPPEL PAR VISITEUR, le plus utile d'abord : son panier, puis un
-- prix qui a baissé, puis ce qu'il cherchait.
create or replace function public.relances_pretes()
returns table (visiteur text, genre text, produit_id text, quoi text, prix_avant bigint, prix bigint, combien int)
language sql stable security definer set search_path = public as $$
  with joignables as (
    select v.cle, v.panier_le from public.visiteurs_push v
     where v.gouts
       and not exists (select 1 from public.envois_visiteurs e
                        where e.visiteur = v.cle and not e.rate
                          and (e.envoye_le at time zone 'Africa/Porto-Novo')::date
                            = (now() at time zone 'Africa/Porto-Novo')::date)
       and not exists (select 1 from public.envois_visiteurs e
                        where e.visiteur = v.cle and e.rate and e.envoye_le > now() - interval '2 hours')
       and (select count(*) from public.envois_visiteurs e
             where e.visiteur = v.cle and not e.rate and e.envoye_le > now() - interval '7 days') < 3
  ),
  en_vente as materialized (select * from public.produits_annoncables()),
  -- Trois heures après le dernier geste, puis une dernière fois le lendemain.
  paniers as (
    select j.cle, r.rang,
           (array_agg(p.id order by p.prix desc, p.id))[1] as pid, count(*)::int as n
      from joignables j
      cross join lateral (
        select count(*)::int as rang, max(e.envoye_le) as dernier from public.envois_visiteurs e
         where e.visiteur = j.cle and e.genre = 'panier' and not e.rate and e.envoye_le > j.panier_le) r
      join public.gouts_visiteurs g on g.visiteur = j.cle and g.genre = 'panier'
      join en_vente p on p.id = g.produit_id
     where j.panier_le < now() - interval '3 hours'
       and ((r.rang = 0 and j.panier_le > now() - interval '2 days')
         or (r.rang = 1 and j.panier_le > now() - interval '4 days' and r.dernier < now() - interval '20 hours'))
     group by j.cle, r.rang
  ),
  -- Cinq pour cent au moins sous le prix vu, ou sous le dernier annoncé ; et
  -- une demi-heure de calme : un prix mal tapé a le temps d'être corrigé.
  baisses as (
    select distinct on (j.cle) j.cle, p.id as pid, a.avant, p.prix
      from joignables j
      join public.gouts_visiteurs g on g.visiteur = j.cle and g.genre in ('vu', 'panier')
      join en_vente p on p.id = g.produit_id
      cross join lateral (
        select least(g.prix_vu, (select min(e.prix) from public.envois_visiteurs e
                                  where e.visiteur = j.cle and e.genre = 'baisse' and not e.rate
                                    and e.produit_id = p.id and e.envoye_le > g.vu_le)) as avant) a
     where p.prix * 100 <= a.avant * 95 and p.modifie_le < now() - interval '30 minutes'
     order by j.cle, p.prix::numeric / a.avant, p.id
  ),
  -- Arrivé APRÈS la recherche, et TOUS les mots y sont.
  trouves as (
    select distinct on (j.cle) j.cle, g.quoi, x.pid, x.n
      from joignables j
      join public.gouts_visiteurs g on g.visiteur = j.cle and g.genre = 'recherche'
      cross join lateral (
        select (array_agg(p.id order by p.cree_le desc, p.id))[1] as pid, count(*)::int as n
          from en_vente p
          left join public.categories c on c.id = p.categorie_id
          left join public.sous_categories s on s.id = p.sous_categorie_id
         where p.cree_le > g.vu_le and p.cree_le < now() - interval '30 minutes'
           and not exists (select 1 from unnest(string_to_array(g.quoi, ' ')) m(mot)
                            where strpos(public.mots_simples(
                              concat_ws(' ', p.nom, p.reference, c.nom, s.nom)), m.mot) = 0)) x
     where x.n > 0
       and not exists (select 1 from public.envois_visiteurs e
                        where e.visiteur = j.cle and e.genre = 'recherche' and not e.rate
                          and e.quoi = g.quoi and e.envoye_le > g.vu_le)
     order by j.cle, g.vu_le desc
  ),
  tout as (
    select 1 as ordre, cle, 'panier' as genre, pid, rang::text as quoi, null::bigint as avant, null::bigint as prix, n from paniers
    union all select 2, cle, 'baisse', pid, '', avant, baisses.prix, 1 from baisses
    union all select 3, cle, 'recherche', pid, trouves.quoi, null, null, n from trouves
  )
  select distinct on (t.cle) t.cle, t.genre, t.pid, t.quoi, t.avant, t.prix, t.n
    from tout t order by t.cle, t.ordre
   limit 200;
$$;
revoke all on function public.relances_pretes() from public, anon, authenticated;

create or replace function public.relances_a_envoyer() returns jsonb
language plpgsql security definer set search_path = public as $$
declare rendu jsonb;
begin
  if not public.heure_de_prevenir() then return '[]'::jsonb; end if;
  -- Deux appels à la fois : le second n'envoie rien.
  if not pg_try_advisory_xact_lock(hashtext('relances_a_envoyer')) then return '[]'::jsonb; end if;
  with pretes as materialized (select * from public.relances_pretes()),
  notes as (
    insert into public.envois_visiteurs (visiteur, genre, produit_id, quoi, prix)
    select r.visiteur, r.genre, r.produit_id, r.quoi, r.prix from pretes r
    returning id, envois_visiteurs.visiteur
  )
  select jsonb_agg(jsonb_build_object(
           'id', n.id, 'genre', r.genre, 'produit_id', r.produit_id, 'nom', p.nom, 'quoi', r.quoi,
           'prix_avant', r.prix_avant, 'prix', r.prix, 'combien', r.combien,
           'devise', coalesce(nullif(b.devise, ''), 'FCFA'),
           'canal', v.canal, 'adresse', v.adresse, 'p256dh', v.p256dh, 'auth', v.auth, 'langue', v.langue))
    into rendu
    from notes n
    join pretes r on r.visiteur = n.visiteur
    join public.visiteurs_push v on v.cle = n.visiteur
    join public.produits p on p.id = r.produit_id
    join public.boutiques b on b.id = p.boutique_id;
  return coalesce(rendu, '[]'::jsonb);
end $$;
revoke all on function public.relances_a_envoyer() from public, anon, authenticated;
grant execute on function public.relances_a_envoyer() to service_role;

create or replace function public.relances_ratees(les_ids bigint[]) returns void
language sql security definer set search_path = public as $$
  update public.envois_visiteurs e set rate = true where e.id = any(les_ids);
$$;
revoke all on function public.relances_ratees(bigint[]) from public, anon, authenticated;
grant execute on function public.relances_ratees(bigint[]) to service_role;

-- ---------- (4.16.0) 5. Le départ, et l'oubli ----------
-- Toutes les cinq minutes de 8 h à 20 h, s'il y a quelqu'un à rappeler. La
-- fonction Edge « prevenir-visiteurs » porte les deux : les retours en
-- stock, et les rappels.
create or replace function public.prevenir_relances() returns boolean
language plpgsql security definer set search_path = public as $$
declare adresse text;
begin
  if not public.heure_de_prevenir() then return false; end if;
  if to_regprocedure('net.http_post(text,jsonb,jsonb,jsonb,integer)') is null then return false; end if;
  select r.url into adresse from public.push_reglage r where r.id = 1;
  if coalesce(adresse, '') = '' or adresse !~ '/envoyer-push/?\Z' then return false; end if;
  if not exists (select 1 from public.relances_pretes()) then return false; end if;
  begin
    perform net.http_post(regexp_replace(adresse, '/envoyer-push/?\Z', '/prevenir-visiteurs'),
      '{}'::jsonb, '{}'::jsonb, '{"Content-Type": "application/json"}'::jsonb, 60000);
  exception when others then
    raise warning 'prevenir_relances : %', sqlerrm;
    return false;
  end;
  return true;
end $$;
revoke all on function public.prevenir_relances() from public, anon, authenticated;

create or replace function public.menage_gouts() returns void
language sql security definer set search_path = public as $$
  delete from public.gouts_visiteurs where vu_le < now() - interval '90 days';
  delete from public.envois_visiteurs where envoye_le < now() - interval '90 days';
$$;
revoke all on function public.menage_gouts() from public, anon, authenticated;

do $$
begin
  if exists (select 1 from pg_extension where extname = 'pg_cron') then
    perform cron.schedule('visiteurs-relances', '2-59/5 7-18 * * *', 'select public.prevenir_relances()');
    perform cron.schedule('visiteurs-menage-gouts', '31 3 * * *', 'select public.menage_gouts()');
  end if;
end $$;

-- ---------- (4.16.0) 6. Le crédit SMS épuisé se dit ----------
-- Le 25 décembre 2026, plus aucun code ne partait et personne ne le
-- savait. La fonction Edge « hook-sms-auth » le signale ; une alerte par
-- heure au plus (alerter_securite), qui sonne chez les superadministrateurs.
create or replace function public.signaler_credit_sms() returns boolean
language sql security definer set search_path = public as $$
  select public.alerter_securite('credit_sms', '', 'Crédit SMS épuisé',
    'Plus aucun code ne part : personne ne peut créer de compte. Rechargez votre compte CREATISINTER.');
$$;
revoke all on function public.signaler_credit_sms() from public, anon, authenticated;
grant execute on function public.signaler_credit_sms() to service_role;

-- L'étape 1 : un produit mis « Non disponible » n'est pas revenu.
create or replace function public.retours_prets() returns setof bigint
language sql stable security definer set search_path = public as $$
  select a.id
    from public.attentes_stock a
    join public.produits p on p.id = a.produit_id
    join public.boutiques b on b.id = p.boutique_id
   where a.prevenu_le is null and a.essais < 3
     and coalesce(p.stock, 0) > 0 and not coalesce(p.sur_commande, false)
     and not coalesce(p.masque, false) and coalesce(b.actif, true)
     -- (4.16.0) Mis « Non disponible » par son vendeur : pas revenu.
     and not coalesce((to_jsonb(p) ->> 'en_pause')::boolean, false)
     and (p.appro_le is null or p.appro_le < (now() at time zone 'Africa/Porto-Novo')::date)
   order by a.cree_le
   limit 200;
$$;
revoke all on function public.retours_prets() from public, anon, authenticated;
