-- =========================================================
-- BIZZOO 4.17.0 — Les campagnes, leurs résultats, et ce que les clients
-- cherchent sans le trouver (supabase/campagnes-visiteurs.sql)
-- =========================================================
-- À QUI : ceux qui ont accepté « Offres et nouveautés », et personne
-- d'autre. Accepter le suivi d'une commande n'est pas accepter une offre.
--
-- LA PROMESSE TIENT TOUJOURS ICI : campagnes et rappels ensemble, une
-- notification par jour, trois par semaine, jamais entre 20 h et 8 h.
--
-- LES RÉSULTATS NE DISENT PAS QUI : « suivis_push » ne connaît ni
-- l'appareil, ni le compte, ni la commande.
--
-- À passer APRÈS relances-visiteurs.sql (4.16.0).

-- (4.1.0) Empruntées plus bas, recopiées telles quelles.
create or replace function public.les_superadmins() returns uuid[]
language sql stable security definer set search_path = public as $$
  select coalesce(array_agg(p.id), '{}'::uuid[])
    from public.profils p
   where p.actif and p.role = 'superadministrateur';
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
revoke all on function public.notifier(uuid[], text, text, text, text, text, text, boolean)
  from public, anon, authenticated;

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

create or replace function public.heure_de_prevenir(quand timestamptz default now()) returns boolean
language sql stable set search_path = public as $$
  select extract(hour from quand at time zone 'Africa/Porto-Novo') between 8 and 19;
$$;
revoke all on function public.heure_de_prevenir(timestamptz) from public, anon, authenticated;

create or replace function public.mots_simples(texte text) returns text
language sql immutable set search_path = public as $$
  select lower(translate(coalesce(texte, ''),
    'àâäáãåçéèêëíìîïñóòôöõúùûüýÿÀÂÄÁÃÅÇÉÈÊËÍÌÎÏÑÓÒÔÖÕÚÙÛÜÝŸ’',
    'aaaaaaceeeeiiiinooooouuuuyyaaaaaaceeeeiiiinooooouuuuyy'''));
$$;
revoke all on function public.mots_simples(text) from public, anon, authenticated;

create or replace function public.produits_annoncables() returns setof public.produits
language sql stable security definer set search_path = public as $$
  select p.* from public.produits p join public.boutiques b on b.id = p.boutique_id
   where (coalesce(p.stock, 0) > 0 or coalesce(p.sur_commande, false))
     and p.prix > 0
     and not coalesce(p.masque, false) and not coalesce(p.en_pause, false) and coalesce(b.actif, true)
     and (p.appro_le is null or p.appro_le < (now() at time zone 'Africa/Porto-Novo')::date);
$$;
revoke all on function public.produits_annoncables() from public, anon, authenticated;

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

-- ---------- (4.17.0) 1. Les campagnes ----------
create table if not exists public.campagnes_push (
  id           bigserial primary key,
  titre        text not null check (length(titre) between 3 and 60),
  corps        text not null check (length(corps) between 3 and 160),
  -- À qui : tous ceux qui acceptent les offres, ou ceux qui ont regardé un
  -- rayon. Rayon supprimé : plus personne, et surtout pas tout le monde.
  cible        text not null default 'tous' check (cible in ('tous', 'categorie')),
  categorie_id text references public.categories(id) on delete set null,
  ouvre        text not null default 'accueil' check (ouvre in ('accueil', 'promos', 'categorie', 'produit', 'boutique')),
  ouvre_id     text not null default '',
  debut_le     timestamptz not null default now(),
  fin_le       timestamptz not null,
  arretee_le   timestamptz,
  cree_par     uuid,
  cree_le      timestamptz not null default now()
);

-- Une campagne compte dans la promesse « une par jour, trois par semaine ».
alter table public.envois_visiteurs add column if not exists campagne_id bigint
  references public.campagnes_push(id) on delete set null;
alter table public.envois_visiteurs drop constraint if exists envois_visiteurs_genre_check;
alter table public.envois_visiteurs add constraint envois_visiteurs_genre_check
  check (genre in ('panier', 'baisse', 'recherche', 'campagne'));

-- CE QUI EST PARTI, OUVERT, VENDU — SANS DIRE À QUI. Aucun lien avec
-- l'appareil ni avec la commande : seulement un numéro tiré au hasard.
create table if not exists public.suivis_push (
  jeton       uuid primary key,
  genre       text not null check (genre in ('retour', 'panier', 'baisse', 'recherche', 'campagne')),
  campagne_id bigint references public.campagnes_push(id) on delete set null,
  envoye_le   timestamptz not null default now(),
  ouvert_le   timestamptz,
  vendu       boolean not null default false,
  montant     bigint not null default 0
);
create index if not exists suivis_push_jour on public.suivis_push (envoye_le);
create index if not exists suivis_push_campagne on public.suivis_push (campagne_id) where campagne_id is not null;

-- Ce qu'on cherche sans le trouver : des mots, comptés par jour.
create table if not exists public.recherches_vides (
  jour date not null,
  mots text not null check (length(mots) between 3 and 60),
  fois int  not null default 1,
  primary key (jour, mots)
);

alter table public.campagnes_push enable row level security;
alter table public.suivis_push enable row level security;
alter table public.recherches_vides enable row level security;
revoke all on public.campagnes_push, public.suivis_push, public.recherches_vides from public, anon, authenticated;
revoke all on sequence public.campagnes_push_id_seq from public, anon, authenticated;

insert into public.debit_reglage (action, maxi, secondes, nom) values
  ('suivi_push', 300, 600, 'suivi des notifications')
on conflict (action) do nothing;

-- ---------- (4.17.0) 2. Composer ----------
create or replace function public.exiger_super_campagnes() returns void
language plpgsql stable security definer set search_path = public as $$
begin
  if auth.uid() is null or not public.est_super() then
    raise exception 'Les campagnes sont réservées au superadministrateur.' using errcode = 'P0001';
  end if;
end $$;
revoke all on function public.exiger_super_campagnes() from public, anon, authenticated;

-- Ceux qu'une cible désigne, envois du jour mis à part.
create or replace function public.vises_campagne(la_cible text, la_categorie text) returns setof text
language sql stable security definer set search_path = public as $$
  select v.cle from public.visiteurs_push v
   where v.bons_plans
     and (la_cible = 'tous'
       or (la_cible = 'categorie' and v.gouts and exists (
             select 1 from public.gouts_visiteurs g join public.produits p on p.id = g.produit_id
              where g.visiteur = v.cle and g.genre in ('vu', 'panier') and p.categorie_id = la_categorie)));
$$;
revoke all on function public.vises_campagne(text, text) from public, anon, authenticated;

-- Avant d'envoyer : combien de personnes, en tout et pour cette cible.
create or replace function public.apercu_campagne(la_cible text, la_categorie text default null) returns jsonb
language plpgsql stable security definer set search_path = public as $$
begin
  perform public.exiger_super_campagnes();
  return jsonb_build_object(
    'offres', (select count(*) from public.visiteurs_push v where v.bons_plans),
    'vises', (select count(*) from public.vises_campagne(la_cible, la_categorie)));
end $$;
revoke all on function public.apercu_campagne(text, text) from public, anon;
grant execute on function public.apercu_campagne(text, text) to authenticated;

create or replace function public.creer_campagne(le_titre text, le_corps text, la_cible text,
  la_categorie text, il_ouvre text, quel_id text, quand timestamptz default null) returns bigint
language plpgsql security definer set search_path = public as $$
declare
  t   text := btrim(regexp_replace(coalesce(le_titre, ''), '\s+', ' ', 'g'));
  c   text := btrim(regexp_replace(coalesce(le_corps, ''), '\s+', ' ', 'g'));
  d   timestamptz := greatest(coalesce(quand, now()), now());
  lui bigint;
begin
  perform public.exiger_super_campagnes();
  perform pg_advisory_xact_lock(hashtext('creer_campagne'));
  if length(t) not between 3 and 60 then
    raise exception 'Le titre doit faire de 3 à 60 caractères.' using errcode = 'P0001';
  end if;
  if length(c) not between 3 and 160 then
    raise exception 'Le message doit faire de 3 à 160 caractères.' using errcode = 'P0001';
  end if;
  if d > now() + interval '30 days' then
    raise exception 'Une campagne se prévoit trente jours à l''avance au plus.' using errcode = 'P0001';
  end if;
  if la_cible is null or la_cible not in ('tous', 'categorie')
     or (la_cible = 'categorie' and not exists (select 1 from public.categories k where k.id = la_categorie)) then
    raise exception 'Choisissez à qui l''envoyer.' using errcode = 'P0001';
  end if;
  if not (case il_ouvre
       when 'accueil' then true
       when 'promos' then true
       when 'categorie' then exists (select 1 from public.categories k where k.id = quel_id)
       when 'boutique' then exists (select 1 from public.boutiques b where b.id = quel_id and coalesce(b.actif, true))
       when 'produit' then exists (select 1 from public.produits_annoncables() p where p.id = quel_id)
       else false end) then
    raise exception 'La page à ouvrir n''existe plus, ou ce produit ne peut pas être acheté en ce moment.' using errcode = 'P0001';
  end if;
  if exists (select 1 from public.campagnes_push x where x.arretee_le is null and x.titre = t and x.corps = c
              and x.cree_le > now() - interval '10 minutes') then
    raise exception 'Cette campagne vient déjà d''être créée.' using errcode = 'P0001';
  end if;
  if (select count(*) from public.campagnes_push x where x.arretee_le is null and x.fin_le > now()) >= 3 then
    raise exception 'Trois campagnes à la fois au plus : chaque personne ne reçoit que trois notifications par semaine.'
      using errcode = 'P0001';
  end if;
  insert into public.campagnes_push (titre, corps, cible, categorie_id, ouvre, ouvre_id, debut_le, fin_le, cree_par)
  values (t, c, la_cible, case when la_cible = 'categorie' then la_categorie end, il_ouvre,
          case when il_ouvre in ('accueil', 'promos') then '' else quel_id end, d, d + interval '3 days', auth.uid())
  returning id into lui;
  return lui;
end $$;
revoke all on function public.creer_campagne(text, text, text, text, text, text, timestamptz) from public, anon;
grant execute on function public.creer_campagne(text, text, text, text, text, text, timestamptz) to authenticated;

create or replace function public.arreter_campagne(laquelle bigint) returns boolean
language plpgsql security definer set search_path = public as $$
begin
  perform public.exiger_super_campagnes();
  update public.campagnes_push c set arretee_le = now()
   where c.id = laquelle and c.arretee_le is null and c.fin_le > now();
  return found;
end $$;
revoke all on function public.arreter_campagne(bigint) from public, anon;
grant execute on function public.arreter_campagne(bigint) to authenticated;

-- ---------- (4.17.0) 3. Partir ----------
-- Trois jours pour toucher tout le monde : qui a déjà eu sa notification du
-- jour la reçoit le lendemain. LES MÊMES LIMITES que « relances_pretes ».
create or replace function public.campagnes_pretes() returns table (visiteur text, campagne bigint)
language sql stable security definer set search_path = public as $$
  select distinct on (v.cle) v.cle, c.id
    from public.campagnes_push c
    cross join lateral public.vises_campagne(c.cible, c.categorie_id) as x(cle)
    join public.visiteurs_push v on v.cle = x.cle
   where c.arretee_le is null and c.debut_le <= now() and c.fin_le > now()
     -- Un produit épuisé depuis ne s'annonce plus.
     and (c.ouvre <> 'produit' or exists (select 1 from public.produits_annoncables() p where p.id = c.ouvre_id))
     and not exists (select 1 from public.envois_visiteurs e
                      where e.visiteur = v.cle and e.campagne_id = c.id and not e.rate)
     and (select count(*) from public.envois_visiteurs e
           where e.visiteur = v.cle and e.campagne_id = c.id and e.rate) < 3
     and not exists (select 1 from public.envois_visiteurs e
                      where e.visiteur = v.cle and not e.rate
                        and (e.envoye_le at time zone 'Africa/Porto-Novo')::date
                          = (now() at time zone 'Africa/Porto-Novo')::date)
     and not exists (select 1 from public.envois_visiteurs e
                      where e.visiteur = v.cle and e.rate and e.envoye_le > now() - interval '2 hours')
     and (select count(*) from public.envois_visiteurs e
           where e.visiteur = v.cle and not e.rate and e.envoye_le > now() - interval '7 days') < 3
   order by v.cle, c.debut_le, c.id
   limit 200;
$$;
revoke all on function public.campagnes_pretes() from public, anon, authenticated;

create or replace function public.campagnes_a_envoyer() returns jsonb
language plpgsql security definer set search_path = public as $$
declare rendu jsonb;
begin
  if not public.heure_de_prevenir() then return '[]'::jsonb; end if;
  -- LE MÊME VERROU que les rappels : jamais les deux à la même personne.
  if not pg_try_advisory_xact_lock(hashtext('relances_a_envoyer')) then return '[]'::jsonb; end if;
  with pretes as materialized (select * from public.campagnes_pretes()),
  notes as (
    insert into public.envois_visiteurs (visiteur, genre, campagne_id)
    select r.visiteur, 'campagne', r.campagne from pretes r
    returning id, envois_visiteurs.visiteur, envois_visiteurs.campagne_id
  )
  select jsonb_agg(jsonb_build_object(
           'id', n.id, 'genre', 'campagne', 'campagne', c.id, 'titre', c.titre, 'corps', c.corps,
           'ouvre', c.ouvre, 'ouvre_id', c.ouvre_id,
           'canal', v.canal, 'adresse', v.adresse, 'p256dh', v.p256dh, 'auth', v.auth, 'langue', v.langue))
    into rendu
    from notes n
    join public.campagnes_push c on c.id = n.campagne_id
    join public.visiteurs_push v on v.cle = n.visiteur;
  return coalesce(rendu, '[]'::jsonb);
end $$;
revoke all on function public.campagnes_a_envoyer() from public, anon, authenticated;
grant execute on function public.campagnes_a_envoyer() to service_role;

create or replace function public.prevenir_campagnes() returns boolean
language plpgsql security definer set search_path = public as $$
declare adresse text;
begin
  if not public.heure_de_prevenir() then return false; end if;
  if to_regprocedure('net.http_post(text,jsonb,jsonb,jsonb,integer)') is null then return false; end if;
  select r.url into adresse from public.push_reglage r where r.id = 1;
  if coalesce(adresse, '') = '' or adresse !~ '/envoyer-push/?\Z' then return false; end if;
  if not exists (select 1 from public.campagnes_pretes()) then return false; end if;
  begin
    perform net.http_post(regexp_replace(adresse, '/envoyer-push/?\Z', '/prevenir-visiteurs'),
      '{}'::jsonb, '{}'::jsonb, '{"Content-Type": "application/json"}'::jsonb, 60000);
  exception when others then
    raise warning 'prevenir_campagnes : %', sqlerrm;
    return false;
  end;
  return true;
end $$;
revoke all on function public.prevenir_campagnes() from public, anon, authenticated;

-- ---------- (4.17.0) 4. Suivre ----------
-- La fonction Edge note ce qui est VRAIMENT parti : [{jeton, genre, campagne}].
create or replace function public.noter_envois(les jsonb) returns void
language sql security definer set search_path = public as $$
  insert into public.suivis_push (jeton, genre, campagne_id)
  select (x ->> 'jeton')::uuid, x ->> 'genre',
         (select c.id from public.campagnes_push c where c.id = (x ->> 'campagne')::bigint)
    from jsonb_array_elements(les) x
  on conflict (jeton) do nothing;
$$;
revoke all on function public.noter_envois(jsonb) from public, anon, authenticated;
grant execute on function public.noter_envois(jsonb) to service_role;

create or replace function public.noter_ouverture(le_jeton uuid) returns boolean
language plpgsql security definer set search_path = public as $$
begin
  if public.trop_de_demandes('suivi_push') then return false; end if;
  update public.suivis_push s set ouvert_le = coalesce(s.ouvert_le, now())
   where s.jeton = le_jeton and s.envoye_le > now() - interval '30 days';
  return found;
end $$;
revoke all on function public.noter_ouverture(uuid) from public;
grant execute on function public.noter_ouverture(uuid) to anon, authenticated;

-- Une commande PAYÉE, passée dans les trois jours après l'ouverture. Le
-- montant est celui de la base, sans la livraison ; la commande n'est pas
-- gardée. Une notification, une vente.
create or replace function public.noter_vente_push(le_jeton uuid, la_commande text) returns boolean
language plpgsql security definer set search_path = public as $$
declare somme bigint;
begin
  if public.trop_de_demandes('suivi_push') then return false; end if;
  select sum(l.prix::bigint * l.quantite) into somme
    from public.suivis_push s
    join public.commandes c on c.id = la_commande and c.etat = 'payee'
     and c.cree_le between s.ouvert_le - interval '5 minutes' and s.ouvert_le + interval '3 days'
    join public.commande_lignes l on l.commande_id = c.id and l.etat <> 'annulee'
   where s.jeton = le_jeton;
  if coalesce(somme, 0) <= 0 then return false; end if;
  update public.suivis_push s set vendu = true, montant = somme where s.jeton = le_jeton and not s.vendu;
  return found;
end $$;
revoke all on function public.noter_vente_push(uuid, text) from public;
grant execute on function public.noter_vente_push(uuid, text) to anon, authenticated;

create or replace function public.noter_recherche_vide(les_mots text) returns void
language plpgsql security definer set search_path = public as $$
declare
  jour_ci date := (now() at time zone 'Africa/Porto-Novo')::date;
  m text := btrim(regexp_replace(public.mots_simples(left(les_mots, 200)), '\s+', ' ', 'g'));
begin
  if public.trop_de_demandes('suivi_push') then return; end if;
  -- Une adresse ou un numéro tapés là ne se gardent pas.
  if length(m) not between 3 and 60 or m ~ '@' or m ~ '(\d[ .-]?){8,}' then return; end if;
  update public.recherches_vides r set fois = r.fois + 1 where r.jour = jour_ci and r.mots = m;
  if found then return; end if;
  if (select count(*) from public.recherches_vides r where r.jour = jour_ci) >= 2000 then return; end if;
  insert into public.recherches_vides as r (jour, mots) values (jour_ci, m)
  on conflict (jour, mots) do update set fois = r.fois + 1;
end $$;
revoke all on function public.noter_recherche_vide(text) from public;
grant execute on function public.noter_recherche_vide(text) to anon, authenticated;

-- ---------- (4.17.0) 5. Lire ----------
create or replace function public.campagnes_liste() returns jsonb
language plpgsql stable security definer set search_path = public as $$
begin
  perform public.exiger_super_campagnes();
  return coalesce((
    select jsonb_agg(to_jsonb(y) order by y.cree_le desc) from (
      select c.id, c.titre, c.corps, c.cible, coalesce(k.nom, '') as categorie, c.ouvre, c.ouvre_id,
             c.debut_le, c.fin_le, c.arretee_le, c.cree_le,
             case when c.arretee_le is not null then 'arretee' when c.fin_le <= now() then 'finie'
                  when c.debut_le > now() then 'prevue' else 'en_cours' end as etat,
             coalesce(s.envoyees, 0) as envoyees, coalesce(s.ouvertes, 0) as ouvertes,
             coalesce(s.ventes, 0) as ventes, coalesce(s.montant, 0) as montant
        from public.campagnes_push c
        left join public.categories k on k.id = c.categorie_id
        left join lateral (
          select count(*) as envoyees, count(p.ouvert_le) as ouvertes,
                 count(*) filter (where p.vendu) as ventes, sum(p.montant) as montant
            from public.suivis_push p where p.campagne_id = c.id) s on true
       order by c.cree_le desc limit 50) y), '[]'::jsonb);
end $$;
revoke all on function public.campagnes_liste() from public, anon;
grant execute on function public.campagnes_liste() to authenticated;

create or replace function public.resultats_push(les_jours int default 30) returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare depuis timestamptz := now() - make_interval(days => least(greatest(coalesce(les_jours, 30), 1), 365));
begin
  perform public.exiger_super_campagnes();
  return jsonb_build_object(
    'appareils', (select count(*) from public.visiteurs_push),
    'offres', (select count(*) from public.visiteurs_push v where v.bons_plans),
    'rappels', (select count(*) from public.visiteurs_push v where v.gouts),
    'genres', coalesce((select jsonb_agg(to_jsonb(y)) from (
      select s.genre, count(*) as envoyees, count(s.ouvert_le) as ouvertes,
             count(*) filter (where s.vendu) as ventes, sum(s.montant) as montant
        from public.suivis_push s where s.envoye_le >= depuis group by s.genre order by count(*) desc, s.genre) y), '[]'::jsonb),
    'recherches', coalesce((select jsonb_agg(to_jsonb(y)) from (
      select r.mots, sum(r.fois) as fois, max(r.jour) as dernier
        from public.recherches_vides r where r.jour >= (depuis at time zone 'Africa/Porto-Novo')::date
       group by r.mots order by sum(r.fois) desc, max(r.jour) desc, r.mots limit 50) y), '[]'::jsonb));
end $$;
revoke all on function public.resultats_push(int) from public, anon;
grant execute on function public.resultats_push(int) to authenticated;

create or replace function public.menage_campagnes() returns void
language sql security definer set search_path = public as $$
  delete from public.suivis_push where envoye_le < now() - interval '1 year';
  delete from public.recherches_vides where jour < current_date - 365;
$$;
revoke all on function public.menage_campagnes() from public, anon, authenticated;

do $$
begin
  if exists (select 1 from pg_extension where extname = 'pg_cron') then
    perform cron.schedule('visiteurs-campagnes', '4-59/5 7-18 * * *', 'select public.prevenir_campagnes()');
    perform cron.schedule('visiteurs-menage-campagnes', '37 3 * * *', 'select public.menage_campagnes()');
  end if;
end $$;
