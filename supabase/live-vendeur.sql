-- =========================================================
-- BIZZOO 4.12.0 — « Je suis en live » : le vendeur annonce son live
--
--   Dans une boutique à vendeurs multiples, ce sont les vendeurs qui
--   passent en direct sur TikTok, chacun sur son compte. Jusqu'ici seul
--   l'administrateur d'une boutique annonçait un live, avec le compte de
--   la boutique.
--
--   1. Chaque vendeur a SON compte TikTok : il le règle lui-même, ou
--      BIZZOO pour lui (à la création du compte, ou après).
--   2. « Je suis en live » : BIZZOO annonce que SA BOUTIQUE est en live,
--      et la notification mène à la page TikTok du vendeur.
--   3. Les garde-fous restent ceux de la boutique : un live à la fois,
--      trois par vingt-quatre heures, tous vendeurs confondus.
--
--   La fonction serveur « annoncer-live » est à redéployer.
--
-- À coller dans Supabase → SQL Editor → New query → Run. Relançable.
-- =========================================================

-- (4.1.0) Empruntées plus bas, recopiées telles quelles.
create or replace function public.est_compte_enseigne() returns boolean
language sql stable security definer set search_path = public as $$
  select coalesce((
    select p.role in ('administrateur', 'moderateur') and p.boutique_id is null
      from public.profils p
     where p.id = auth.uid() and p.actif), false)
     and public.role_courant() is not null;
$$;


create or replace function public.est_admin_bizzoo() returns boolean
language sql stable security definer set search_path = public as $$
  select coalesce(public.role_courant() = 'administrateur', false)
     and public.est_compte_enseigne();
$$;


create or replace function public.est_vendeur() returns boolean
language sql stable security definer set search_path = public as $$
  select coalesce(public.role_courant() = 'vendeur', false);
$$;


create or replace function public.lien_tiktok(brut text) returns text
language sql immutable as $$
  select case
    when coalesce(trim(brut), '') = '' then ''
    when trim(brut) ~* '^https?://' then trim(brut)
    when trim(brut) ~* '^(www\.)?tiktok\.com/' then 'https://' || trim(brut)
    else 'https://www.tiktok.com/@' || regexp_replace(trim(brut), '^@+', '')
  end;
$$;


-- ---------- (4.12.0) 1. Le compte TikTok de chaque vendeur ----------
-- Jusqu'ici, seule une boutique avait un compte TikTok, et seul son
-- administrateur annonçait un live. Dans une boutique à vendeurs
-- multiples, ce sont les vendeurs qui passent en direct, chacun sur SON
-- compte. Le sien se range ici ; lui-même le règle, ou BIZZOO pour lui.
create table if not exists public.vendeurs_tiktok (
  vendeur_id uuid primary key references public.profils(id) on delete cascade,
  tiktok     text not null check (length(tiktok) between 1 and 200),
  maj_le     timestamptz not null default now()
);
alter table public.vendeurs_tiktok enable row level security;
-- Aucune règle : seules les fonctions ci-dessous y passent.
revoke all on public.vendeurs_tiktok from public, anon, authenticated;

-- Le live dit quel vendeur l'a lancé (vide : l'administrateur de la boutique).
alter table public.lives_tiktok add column if not exists vendeur_id uuid;

-- Un compte TikTok bien écrit : « @moncompte », « moncompte », ou
-- l'adresse d'une page TikTok. Rien d'autre — la notification mène tous
-- les clients à cette adresse : elle ne doit pouvoir mener que chez
-- TikTok. « null » : refusé. Vide : pas de compte.
create or replace function public.tiktok_propre(brut text) returns text
language plpgsql immutable as $$
declare t text := btrim(coalesce(brut, ''));
begin
  if t = '' then return ''; end if;
  if t ~ '\A@?[A-Za-z0-9._]{2,24}\Z' then
    return '@' || regexp_replace(t, '\A@', '');
  end if;
  if t ~* '\A(www\.|vm\.|vt\.|m\.)?tiktok\.com/' then t := 'https://' || t; end if;
  if length(t) <= 200 and t ~* '\Ahttps://(www\.|vm\.|vt\.|m\.)?tiktok\.com/[A-Za-z0-9@._/?=&%+-]{1,170}\Z' then
    return t;
  end if;
  return null;
end $$;
revoke all on function public.tiktok_propre(text) from public, anon, authenticated;

-- Régler le compte TikTok d'un vendeur : lui-même (cible vide), le
-- superadministrateur ou l'administrateur de BIZZOO.
create or replace function public.regler_tiktok_vendeur(cible uuid, tiktok text)
returns text
language plpgsql security definer set search_path = public as $$
declare
  moi    uuid := auth.uid();
  qui    uuid := coalesce(cible, auth.uid());
  propre text;
begin
  if moi is null or not (public.est_super() or public.est_admin_bizzoo()
                         or (qui = moi and public.est_vendeur())) then
    raise exception 'Le compte TikTok d''un vendeur est réglé par lui-même ou par BIZZOO.' using errcode = '42501';
  end if;
  if not exists (select 1 from public.profils p where p.id = qui and p.role = 'vendeur') then
    raise exception 'Ce compte n''est pas un vendeur.' using errcode = 'P0001';
  end if;
  propre := public.tiktok_propre(tiktok);
  if propre is null then
    raise exception 'Ce n''est pas un compte TikTok : écrivez « @moncompte », ou collez l''adresse de votre page TikTok.'
      using errcode = 'P0001';
  end if;
  if propre = '' then
    delete from public.vendeurs_tiktok where vendeur_id = qui;
    return '';
  end if;
  insert into public.vendeurs_tiktok as t (vendeur_id, tiktok, maj_le) values (qui, propre, now())
  on conflict (vendeur_id) do update set tiktok = excluded.tiktok, maj_le = now();
  return propre;
end $$;
revoke all on function public.regler_tiktok_vendeur(uuid, text) from public, anon;
grant execute on function public.regler_tiktok_vendeur(uuid, text) to authenticated;

-- Le lire : les mêmes.
create or replace function public.tiktok_vendeur(cible uuid default null) returns text
language plpgsql stable security definer set search_path = public as $$
declare qui uuid := coalesce(cible, auth.uid());
begin
  if auth.uid() is null or not (public.est_super() or public.est_admin_bizzoo()
                                or (qui = auth.uid() and public.est_vendeur())) then
    raise exception 'Le compte TikTok d''un vendeur est réglé par lui-même ou par BIZZOO.' using errcode = '42501';
  end if;
  return coalesce((select t.tiktok from public.vendeurs_tiktok t where t.vendeur_id = qui), '');
end $$;
revoke all on function public.tiktok_vendeur(uuid) from public, anon;
grant execute on function public.tiktok_vendeur(uuid) to authenticated;

-- ---------- (4.12.0) 2. « Je suis en live » ----------
-- Ce que l'écran du vendeur montre : son compte TikTok, et pour chaque
-- boutique à vendeurs multiples où il a des produits, si un live y est en
-- cours (le sien, ou celui d'un autre) et combien il en reste aujourd'hui.
create or replace function public.mon_live_vendeur() returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare
  moi uuid := auth.uid();
  t   text;
begin
  if moi is null or not public.est_vendeur() then
    raise exception 'Réservé aux vendeurs.' using errcode = '42501';
  end if;
  t := coalesce((select x.tiktok from public.vendeurs_tiktok x where x.vendeur_id = moi), '');
  return jsonb_build_object(
    'tiktok', t,
    'lien', public.lien_tiktok(t),
    'boutiques', coalesce((
      select jsonb_agg(jsonb_build_object(
               'id', b.id, 'nom', b.nom,
               'en_live', l.id is not null,
               'a_moi', coalesce(l.vendeur_id = moi, false),
               'debut', l.debut,
               'restant', greatest(0, 3 - (select count(*)::int from public.lives_tiktok k
                                            where k.boutique_id = b.id and k.debut > now() - interval '24 hours')))
               order by b.nom)
        from public.boutiques b
        left join lateral (
          select k.id, k.vendeur_id, k.debut from public.lives_tiktok k
           where k.boutique_id = b.id and k.fin is null and k.debut > now() - interval '4 hours'
           order by k.debut desc limit 1) l on true
       where b.actif and b.vendeurs = 'multiples'
         and exists (select 1 from public.produits_prive pp
                       join public.produits p on p.id = pp.produit_id
                      where pp.vendeur_id = moi and p.boutique_id = b.id)), '[]'::jsonb));
end $$;
revoke all on function public.mon_live_vendeur() from public, anon;
grant execute on function public.mon_live_vendeur() to authenticated;

-- Le vendeur annonce son live. La boutique annoncée est celle où il vend
-- (à choisir s'il vend dans plusieurs) ; le lien est celui de SON compte
-- TikTok. LES GARDE-FOUS SONT CEUX DE LA BOUTIQUE, pas du vendeur : un
-- seul live à la fois par boutique, trois par vingt-quatre heures — dix
-- vendeurs ne font pas sonner les clients trente fois.
create or replace function public.demarrer_live_vendeur(cible text default null) returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  moi     uuid := auth.uid();
  b       public.boutiques%rowtype;
  choix   text := nullif(btrim(coalesce(cible, '')), '');
  combien int;
  lien    text;
  courant public.lives_tiktok%rowtype;
  nouveau bigint;
begin
  if moi is null or not public.est_vendeur()
     or not exists (select 1 from public.profils p
                     where p.id = moi and p.actif and not coalesce(p.a_valider, false)) then
    raise exception 'Seul un vendeur validé annonce son live.' using errcode = '42501';
  end if;
  select count(*)::int, min(x.id) into combien, b.id
    from public.boutiques x
   where x.actif and x.vendeurs = 'multiples' and (choix is null or x.id = choix)
     and exists (select 1 from public.produits_prive pp
                   join public.produits p on p.id = pp.produit_id
                  where pp.vendeur_id = moi and p.boutique_id = x.id);
  if combien = 0 then
    raise exception 'Vous n''avez pas de produit dans une boutique ouverte à vendeurs multiples : il n''y a pas de boutique à annoncer.'
      using errcode = 'P0001';
  end if;
  if combien > 1 then
    raise exception 'Vous vendez dans plusieurs boutiques : choisissez celle à annoncer.' using errcode = 'P0001';
  end if;
  select * into b from public.boutiques where id = b.id;
  lien := public.lien_tiktok(coalesce((select t.tiktok from public.vendeurs_tiktok t where t.vendeur_id = moi), ''));
  if lien = '' then
    raise exception 'Ajoutez d''abord votre compte TikTok : c''est la page que la notification ouvrira.'
      using errcode = 'P0001';
  end if;
  -- Le même verrou que le live de la boutique : jamais deux à la fois.
  perform pg_advisory_xact_lock(hashtext('live:' || b.id));
  select * into courant from public.lives_tiktok
   where boutique_id = b.id and fin is null and debut > now() - interval '4 hours'
   order by debut desc limit 1;
  if found then
    if courant.vendeur_id = moi then
      return jsonb_build_object('id', courant.id, 'boutique', b.id, 'nom', b.nom,
        'lien', courant.lien, 'deja', true);
    end if;
    raise exception 'Un live de « % » est déjà annoncé en ce moment : attendez qu''il se termine.', b.nom
      using errcode = 'P0001';
  end if;
  if (select count(*) from public.lives_tiktok
       where boutique_id = b.id and debut > now() - interval '24 hours') >= 3 then
    raise exception 'Trois lives de « % » annoncés en 24 heures : c''est le maximum, pour ne pas lasser les clients.', b.nom
      using errcode = 'P0001';
  end if;
  update public.lives_tiktok set fin = now() where boutique_id = b.id and fin is null;
  insert into public.lives_tiktok (boutique_id, lien, lance_par, vendeur_id)
  values (b.id, lien, moi, moi) returning id into nouveau;
  return jsonb_build_object('id', nouveau, 'boutique', b.id, 'nom', b.nom, 'lien', lien, 'deja', false);
end $$;
revoke all on function public.demarrer_live_vendeur(text) from public, anon;
grant execute on function public.demarrer_live_vendeur(text) to authenticated;

-- Il arrête le sien (l'administrateur de la boutique garde « arreter_live »).
create or replace function public.arreter_live_vendeur() returns int
language plpgsql security definer set search_path = public as $$
declare combien int;
begin
  if auth.uid() is null or not public.est_vendeur() then
    raise exception 'Réservé aux vendeurs.' using errcode = '42501';
  end if;
  update public.lives_tiktok set fin = now() where vendeur_id = auth.uid() and fin is null;
  get diagnostics combien = row_count;
  return combien;
end $$;
revoke all on function public.arreter_live_vendeur() from public, anon;
grant execute on function public.arreter_live_vendeur() to authenticated;
