-- =========================================================
-- « Quelque chose a changé ? » (4.18.0)
--   1. rien ne bouge : même réponse, même pour un visiteur ;
--   2. ajout, modification, suppression : la bonne partie change, et
--      l'empreinte du seul produit touché ;
--   3. rien de privé ne sort.
-- =========================================================
\set ON_ERROR_STOP on
\set QUIET on
\pset tuples_only on
\pset format unaligned
set client_min_messages = notice;
select essai.titre('La question légère');
insert into public.boutiques (id, nom, actif) values ('bou_leg', 'Boutique légère', true);
insert into public.produits (id, boutique_id, nom, prix, stock) values ('leg_1', 'bou_leg', 'Un', 1000, 5), ('leg_2', 'bou_leg', 'Deux', 2000, 5);
create function pg_temp.etat() returns jsonb language plpgsql as $$
declare r jsonb; begin
  perform essai.personne(); set local role anon; r := public.etat_catalogue(true); reset role; return r; end $$;
create function pg_temp.differe(a jsonb, b jsonb) returns text language sql as $$
  select coalesce(string_agg(k, ',' order by k), 'rien') from jsonb_object_keys(a) k where k <> 'empreintes' and a -> k is distinct from b -> k $$;
create function pg_temp.touches(a jsonb, b jsonb) returns text language sql as $$
  select coalesce(string_agg(k, ',' order by k), 'aucun') from (select jsonb_object_keys(a -> 'empreintes') k union select jsonb_object_keys(b -> 'empreintes')) x
   where a -> 'empreintes' -> k is distinct from b -> 'empreintes' -> k $$;
select pg_temp.etat() as a \gset
select essai.egal(pg_temp.differe(:'a', pg_temp.etat()) || '/' || pg_temp.touches(:'a', pg_temp.etat()), 'rien/aucun', 'rien n''a bougé');
update public.produits set stock = 4 where id = 'leg_1';
select pg_temp.etat() as b \gset
select essai.egal(pg_temp.differe(:'a', :'b') || '/' || pg_temp.touches(:'a', :'b'), 'produits/leg_1', 'un stock change : ce produit-là');
delete from public.produits where id = 'leg_2';
select pg_temp.etat() as c \gset
select essai.egal(pg_temp.touches(:'b', :'c'), 'leg_2', 'un produit supprimé se voit');
select essai.egal(pg_temp.differe(:'b', :'c') like '%produits%', true, 'et la partie « produits » change');
update public.boutiques set slogan = 'Neuf' where id = 'bou_leg';
select essai.egal(pg_temp.differe(:'c', pg_temp.etat()), 'boutiques', 'une boutique change : elle seule');
select essai.egal((select string_agg(k, ',' order by k) from jsonb_object_keys(:'c'::jsonb) k),
  'boutiques,categories,empreintes,enseigne,points,produits,slides', 'rien d''autre ne sort');
select essai.egal(public.etat_catalogue() ? 'empreintes', false, 'sans les demander, pas d''empreintes');
