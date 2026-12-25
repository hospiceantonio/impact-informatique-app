-- =========================================================
-- BIZZOO 4.15.0 — Les visiteurs joignables : des notifications SANS
-- COMPTE, « Me prévenir » sur un produit épuisé, et le choix de ce
-- qu'on reçoit (supabase/visiteurs-joignables.sql)
-- =========================================================
-- Presque tous les visiteurs repartent sans compte : personne ne pouvait
-- plus leur écrire. Désormais un téléphone ou un navigateur peut donner
-- son accord, sans compte. Ce qui est gardé : de quoi lui envoyer une
-- notification, ce qu'il a DEMANDÉ, et ce qu'il accepte. Ni nom, ni
-- numéro, ni adresse, ni lien avec les statistiques de visite.
--
-- LA CLÉ est tirée au hasard par l'appareil, qui est seul à la connaître :
-- elle seule permet de lire ou de changer ses choix.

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

-- ---------- (4.15.0) 1. Les tables ----------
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

insert into public.debit_reglage (action, maxi, secondes, nom) values
  ('visiteur_push', 300, 600, 'réglage des notifications d''un visiteur')
on conflict (action) do nothing;

-- ---------- (4.15.0) 2. Ce que l'appareil peut faire, avec sa clé ----------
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

-- L'appareil se déclare, ou redonne son adresse à l'ouverture (elle
-- change parfois). « veut_bons_plans » vide : son choix ne bouge pas.
--
-- L'ADRESSE D'UN NAVIGATEUR n'est pas crue : le serveur de BIZZOO va y
-- écrire. Seuls les services de notification connus sont admis — sinon
-- n'importe qui ferait appeler n'importe quelle adresse par BIZZOO.
create or replace function public.declarer_visiteur(
  la_cle text, le_canal text, l_adresse text, la_p256dh text default '', le_secret text default '',
  la_langue text default 'fr', veut_bons_plans boolean default null)
returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  lg text := case when la_langue = 'en' then 'en' else 'fr' end;
  a  text := trim(coalesce(l_adresse, ''));
begin
  if public.trop_de_demandes('visiteur_push') then
    raise exception 'Trop de demandes en peu de temps. Réessayez dans quelques minutes.' using errcode = 'P0001';
  end if;
  if coalesce(la_cle, '') !~ '\A[a-z0-9]{32,64}\Z' then
    raise exception 'Appareil illisible.' using errcode = 'P0001';
  end if;
  if le_canal = 'web' then
    if length(a) > 2000
       or a !~ '^https://(fcm\.googleapis\.com|updates\.push\.services\.mozilla\.com|web\.push\.apple\.com|([a-z0-9-]+\.)+notify\.windows\.com)/'
       or length(coalesce(la_p256dh, '')) not between 40 and 200
       or length(coalesce(le_secret, '')) not between 10 and 100 then
      raise exception 'Abonnement du navigateur illisible.' using errcode = 'P0001';
    end if;
  elsif le_canal = 'android' then
    if length(a) not between 20 and 4096 or a ~ '\s' then
      raise exception 'Jeton de notification invalide.' using errcode = 'P0001';
    end if;
  else
    raise exception 'Appareil illisible.' using errcode = 'P0001';
  end if;
  -- Le même appareil a perdu sa clé (données du navigateur effacées) :
  -- l'ancienne déclaration s'en va, il ne sonnera pas deux fois.
  delete from public.visiteurs_push v where v.adresse = a and v.cle <> la_cle;
  insert into public.visiteurs_push as v
    (cle, canal, adresse, p256dh, auth, langue, bons_plans, bons_plans_le)
  values (la_cle, le_canal, a,
          case when le_canal = 'web' then la_p256dh else '' end,
          case when le_canal = 'web' then le_secret else '' end,
          lg, coalesce(veut_bons_plans, false), case when veut_bons_plans then now() end)
  on conflict (cle) do update
     set canal = excluded.canal, adresse = excluded.adresse,
         p256dh = excluded.p256dh, auth = excluded.auth, langue = excluded.langue, vu_le = now(),
         bons_plans = coalesce(veut_bons_plans, v.bons_plans),
         bons_plans_le = case when veut_bons_plans is null then v.bons_plans_le
                              when veut_bons_plans then coalesce(v.bons_plans_le, now()) end;
  return public.etat_visiteur(la_cle);
end $$;
revoke all on function public.declarer_visiteur(text, text, text, text, text, text, boolean) from public;
grant execute on function public.declarer_visiteur(text, text, text, text, text, text, boolean) to anon, authenticated;

-- Les offres et nouveautés : oui, ou non.
create or replace function public.regler_visiteur(la_cle text, veut_bons_plans boolean) returns jsonb
language plpgsql security definer set search_path = public as $$
begin
  if public.trop_de_demandes('visiteur_push') then
    raise exception 'Trop de demandes en peu de temps. Réessayez dans quelques minutes.' using errcode = 'P0001';
  end if;
  update public.visiteurs_push v
     set bons_plans = coalesce(veut_bons_plans, false),
         bons_plans_le = case when veut_bons_plans then coalesce(v.bons_plans_le, now()) end
   where v.cle = la_cle;
  return public.etat_visiteur(la_cle);
end $$;
revoke all on function public.regler_visiteur(text, boolean) from public;
grant execute on function public.regler_visiteur(text, boolean) to anon, authenticated;

-- « Me prévenir » (oui) ou « Ne plus me prévenir » (non). Trente
-- produits au plus par appareil.
create or replace function public.attendre_produit(la_cle text, le_produit text, oui boolean default true)
returns jsonb
language plpgsql security definer set search_path = public as $$
begin
  if public.trop_de_demandes('visiteur_push') then
    raise exception 'Trop de demandes en peu de temps. Réessayez dans quelques minutes.' using errcode = 'P0001';
  end if;
  -- La ligne de l'appareil est tenue le temps de compter ses demandes.
  perform 1 from public.visiteurs_push v where v.cle = la_cle for update;
  if not found then
    return null;                              -- l'appareil n'est plus connu : il se redéclare
  end if;
  if not coalesce(oui, true) then
    delete from public.attentes_stock a where a.visiteur = la_cle and a.produit_id = le_produit;
    return public.etat_visiteur(la_cle);
  end if;
  if not exists (select 1 from public.produits p where p.id = le_produit and not coalesce(p.masque, false)) then
    raise exception 'Ce produit n''est plus au catalogue.' using errcode = 'P0001';
  end if;
  if (select count(*) from public.attentes_stock a
       where a.visiteur = la_cle and a.prevenu_le is null and a.produit_id <> le_produit) >= 30 then
    raise exception 'Vous attendez déjà 30 produits : retirez-en un d''abord.' using errcode = 'P0001';
  end if;
  insert into public.attentes_stock as a (visiteur, produit_id) values (la_cle, le_produit)
  on conflict on constraint attentes_stock_une
  do update set cree_le = now(), prevenu_le = null, essais = 0;
  return public.etat_visiteur(la_cle);
end $$;
revoke all on function public.attendre_produit(text, text, boolean) from public;
grant execute on function public.attendre_produit(text, text, boolean) to anon, authenticated;

-- « Ne plus rien recevoir » : tout s'efface.
create or replace function public.oublier_visiteur(la_cle text) returns boolean
language plpgsql security definer set search_path = public as $$
begin
  delete from public.visiteurs_push v where v.cle = la_cle;
  return found;
end $$;
revoke all on function public.oublier_visiteur(text) from public;
grant execute on function public.oublier_visiteur(text) to anon, authenticated;

-- ---------- (4.15.0) 3. L'envoi : le produit attendu est revenu ----------
-- Jamais entre 20 h et 8 h, heure du Bénin.
create or replace function public.heure_de_prevenir(quand timestamptz default now()) returns boolean
language sql stable set search_path = public as $$
  select extract(hour from quand at time zone 'Africa/Porto-Novo') between 8 and 19;
$$;
revoke all on function public.heure_de_prevenir(timestamptz) from public, anon, authenticated;

-- Les demandes dont le produit est VRAIMENT disponible, maintenant — la
-- même règle que l'écran (Catalogue.statut) : des pièces en stock, pas
-- « sur commande », pas « en approvisionnement », pas masqué, boutique
-- ouverte.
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

-- Pour la fonction serveur seulement : ce qui part, marqué AU PASSAGE —
-- un appel rejoué, ou forgé, ne fait rien partir une seconde fois.
create or replace function public.retours_a_envoyer() returns jsonb
language plpgsql security definer set search_path = public as $$
declare rendu jsonb;
begin
  if not public.heure_de_prevenir() then return '[]'::jsonb; end if;
  with pris as (
    update public.attentes_stock a
       set prevenu_le = now(), essais = a.essais + 1
     where a.id in (select x.id from public.attentes_stock x
                     where x.id in (select public.retours_prets()) and x.prevenu_le is null
                       for update skip locked)
    returning a.id, a.visiteur, a.produit_id
  )
  select jsonb_agg(jsonb_build_object(
           'id', pris.id, 'produit_id', pris.produit_id, 'nom', p.nom,
           'canal', v.canal, 'adresse', v.adresse, 'p256dh', v.p256dh, 'auth', v.auth, 'langue', v.langue))
    into rendu
    from pris
    join public.visiteurs_push v on v.cle = pris.visiteur
    join public.produits p on p.id = pris.produit_id;
  return coalesce(rendu, '[]'::jsonb);
end $$;
revoke all on function public.retours_a_envoyer() from public, anon, authenticated;
grant execute on function public.retours_a_envoyer() to service_role;

-- Un envoi raté (service de notification en panne) repart au passage
-- suivant, trois essais en tout.
create or replace function public.retours_rates(les_ids bigint[]) returns void
language sql security definer set search_path = public as $$
  update public.attentes_stock a set prevenu_le = null where a.id = any(les_ids);
$$;
revoke all on function public.retours_rates(bigint[]) from public, anon, authenticated;
grant execute on function public.retours_rates(bigint[]) to service_role;

-- Un appareil que le service de notification ne connaît plus : oublié.
create or replace function public.visiteur_mort(l_adresse text) returns void
language sql security definer set search_path = public as $$
  delete from public.visiteurs_push v where v.adresse = l_adresse;
$$;
revoke all on function public.visiteur_mort(text) from public, anon, authenticated;
grant execute on function public.visiteur_mort(text) to service_role;

-- Toutes les cinq minutes en journée : s'il y a quelqu'un à prévenir, et
-- seulement alors, la fonction Edge « prevenir-visiteurs » est appelée.
create or replace function public.prevenir_retours() returns boolean
language plpgsql security definer set search_path = public as $$
declare adresse text;
begin
  if not public.heure_de_prevenir() then return false; end if;
  if to_regprocedure('net.http_post(text,jsonb,jsonb,jsonb,integer)') is null then return false; end if;
  select r.url into adresse from public.push_reglage r where r.id = 1;
  if coalesce(adresse, '') = '' or adresse !~ '/envoyer-push/?\Z' then return false; end if;
  if not exists (select 1 from public.retours_prets()) then return false; end if;
  begin
    perform net.http_post(regexp_replace(adresse, '/envoyer-push/?\Z', '/prevenir-visiteurs'),
      '{}'::jsonb, '{}'::jsonb, '{"Content-Type": "application/json"}'::jsonb, 60000);
  exception when others then
    raise warning 'prevenir_retours : %', sqlerrm;
    return false;
  end;
  return true;
end $$;
revoke all on function public.prevenir_retours() from public, anon, authenticated;

-- Le ménage : une demande ne se garde pas plus de 90 jours, ni un
-- appareil qu'on n'a pas revu depuis six mois.
create or replace function public.menage_visiteurs() returns void
language sql security definer set search_path = public as $$
  delete from public.attentes_stock where cree_le < now() - interval '90 days';
  delete from public.visiteurs_push where vu_le < now() - interval '180 days';
$$;
revoke all on function public.menage_visiteurs() from public, anon, authenticated;
do $$
begin
  if exists (select 1 from pg_extension where extname = 'pg_cron') then
    perform cron.schedule('visiteurs-retours', '*/5 7-18 * * *', 'select public.prevenir_retours()');
    perform cron.schedule('visiteurs-menage', '27 3 * * *', 'select public.menage_visiteurs()');
  end if;
end $$;
