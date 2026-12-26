-- =========================================================
-- BIZZOO 4.18.0 — « Quelque chose a changé ? »
-- (supabase/catalogue-leger.sql)
-- =========================================================
-- Chaque téléphone ouvert reprenait TOUT le catalogue toutes les 45
-- secondes, changé ou non : c'est ce qui a mis la base à genoux le
-- 26 décembre 2026. Il pose désormais une question de quelques
-- millisecondes, et ne reprend que ce qui a changé.
--
-- « xmin » est le numéro de la dernière écriture d'une ligne : PostgreSQL
-- le tient lui-même, aucune modification ne peut l'oublier (une colonne
-- « modifie_le », si). Compte, somme et maximum : un ajout, une
-- modification ou une suppression change au moins l'un des trois.
--
-- Rien de lisible ne sort d'ici : des compteurs, et l'identifiant de
-- produits que le catalogue public montre déjà.

create or replace function public.etat_catalogue(avec_produits boolean default false) returns jsonb
language sql stable security definer set search_path = public as $$
  select jsonb_build_object(
    'enseigne', (select concat_ws(':', count(*), sum(t.xmin::text::bigint), max(t.xmin::text::bigint)) from public.boutique t),
    'boutiques', (select concat_ws(':', count(*), sum(t.xmin::text::bigint), max(t.xmin::text::bigint)) from public.boutiques t),
    'categories', (select concat_ws(':', count(*), sum(t.xmin::text::bigint), max(t.xmin::text::bigint)) from public.categories t)
      || '/' || (select concat_ws(':', count(*), sum(t.xmin::text::bigint), max(t.xmin::text::bigint)) from public.sous_categories t),
    'slides', (select concat_ws(':', count(*), sum(t.xmin::text::bigint), max(t.xmin::text::bigint)) from public.slides t),
    'produits', (select concat_ws(':', count(*), sum(t.xmin::text::bigint), max(t.xmin::text::bigint)) from public.produits t),
    -- Où se récupère un article, et les prix d'un revendeur : des tables
    -- que le client ne lit pas.
    'points', (select concat_ws(':', count(*), sum(t.xmin::text::bigint), max(t.xmin::text::bigint)) from public.produits_prive t)
      || '/' || (select concat_ws(':', count(*), sum(t.xmin::text::bigint), max(t.xmin::text::bigint)) from public.vendeurs_lieux t)
      || '/' || (select md5(coalesce(string_agg(v.id::text || coalesce(v.nom, ''), ',' order by v.id), ''))
                   from public.profils v where v.role = 'vendeur'))
    || case when avec_produits then jsonb_build_object('empreintes',
         (select coalesce(jsonb_object_agg(t.id, t.xmin::text), '{}'::jsonb) from public.produits t))
       else '{}'::jsonb end;
$$;
revoke all on function public.etat_catalogue(boolean) from public;
grant execute on function public.etat_catalogue(boolean) to anon, authenticated;
