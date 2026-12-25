-- =========================================================
-- Les rappels selon ce que le visiteur regarde (4.16.0)
--
-- Ce qu'on prouve :
--   1. sans le second accord, rien n'est noté ; le retirer efface tout ;
--   2. le prix retenu est celui de la base ; ni numéro ni adresse gardés ;
--   3. panier : après trois heures, une dernière fois le lendemain, et
--      plus rien une fois acheté ou vidé ;
--   4. baisse de prix : cinq pour cent au moins, sur un produit qu'on peut
--      acheter, une seule fois par prix ;
--   5. recherche : un produit arrivé APRÈS, avec tous les mots ;
--   6. un par jour, trois par semaine, jamais la nuit ; un raté attend ;
--   7. un produit « Non disponible » ne revient pas ; le crédit SMS se dit.
-- =========================================================

\set ON_ERROR_STOP on
\set QUIET on
\pset tuples_only on
\pset format unaligned
set client_min_messages = notice;
\set A '''aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa'''

select essai.titre('Le décor');
insert into public.boutiques (id, nom, actif) values ('bou_rl', 'Boutique rappels', true) on conflict (id) do nothing;
insert into public.produits (id, boutique_id, nom, prix, stock, code, cree_le, modifie_le) values
  ('rl_1', 'bou_rl', 'Clavier', 10000, 5, 'RL1', now() - interval '30 days', now() - interval '30 days'),
  ('rl_2', 'bou_rl', 'Souris', 4000, 5, 'RL2', now() - interval '30 days', now() - interval '30 days'),
  ('rl_m', 'bou_rl', 'Masqué', 4000, 5, 'RL3', now() - interval '30 days', now() - interval '30 days');
update public.produits set masque = true where id = 'rl_m';
select pg_get_functiondef('public.heure_de_prevenir(timestamptz)'::regprocedure) as vraie_heure \gset
create or replace function public.heure_de_prevenir(quand timestamptz default now()) returns boolean
language sql stable set search_path = public as $$ select true $$;
-- Un appel de l'envoi, et ce qu'il a choisi.
create or replace function essai.rappel() returns text language sql as $$
  select coalesce(string_agg((x ->> 'genre') || ':' || (x ->> 'produit_id'), ','), '') from jsonb_array_elements(public.relances_a_envoyer()) x
   where x ->> 'adresse' = 'jeton-rappels-0000000001' $$;
-- Le temps passe pour cet appareil.
create or replace function essai.vieillir(d interval) returns void language sql as $$
  update public.visiteurs_push set panier_le = panier_le - d where cle = repeat('a', 36);
  update public.gouts_visiteurs set vu_le = vu_le - d where visiteur = repeat('a', 36);
  update public.envois_visiteurs set envoye_le = envoye_le - d where visiteur = repeat('a', 36) $$;

select essai.titre('1. Le second accord');
select essai.personne(); set role anon;
select public.declarer_visiteur(:A, 'android', 'jeton-rappels-0000000001', '', '', 'fr', true) as r \gset
select essai.verifie(public.noter_visiteur(:A, 'vu', array['rl_1']) is null, 'accepter les offres ne suffit pas : rien n''est noté');
select public.regler_gouts(:A, true) as r \gset
select essai.egal(:'r'::jsonb ->> 'gouts', 'true', 'accepté, à part');
select essai.verifie(public.noter_visiteur(:A, 'vu', array['rl_1', 'rl_m', 'inconnu']), 'un produit vu');
select essai.verifie(public.noter_visiteur(repeat('z', 36), 'vu', array['rl_1']) is null, 'un appareil inconnu ne note rien');
select essai.refuse($$select * from public.gouts_visiteurs$$, 'personne ne lit ce qui est retenu');
select essai.refuse($$select * from public.envois_visiteurs$$, 'ni ce qui est parti');
select essai.refuse($$select public.relances_a_envoyer()$$, 'ni ne fait sortir les adresses');
select essai.refuse($$select public.signaler_credit_sms()$$, 'ni ne déclenche l''alerte SMS');
reset role;
select essai.egal((select string_agg(quoi || '=' || prix_vu, ',') from public.gouts_visiteurs where visiteur = :A), 'rl_1=10000',
  'le prix est celui de la base ; masqué et inconnu écartés');
set role anon;
select public.regler_gouts(:A, false) as r \gset
reset role;
select essai.egal((select count(*)::int from public.gouts_visiteurs where visiteur = :A), 0, 'retiré : tout s''efface aussitôt');
select essai.verifie((select bons_plans from public.visiteurs_push where cle = :A), '… et les offres restent');
set role anon;
select public.regler_gouts(:A, true) as r \gset

select essai.titre('2. Ce qui ne se garde pas');
select essai.verifie(not public.noter_visiteur(:A, 'recherche', array['01 97 00 00 00']), 'un numéro de téléphone');
select essai.verifie(not public.noter_visiteur(:A, 'recherche', array['awa@exemple.bj']), 'une adresse e-mail');
select essai.verifie(not public.noter_visiteur(:A, 'recherche', array['a']), 'une seule lettre');
select essai.verifie(not public.noter_visiteur(:A, 'autre', array['x']), 'un genre inconnu');
reset role;

select essai.titre('3. Le panier oublié');
select public.noter_visiteur(:A, 'panier', array['rl_1', 'rl_2']) as r \gset
select essai.egal(essai.rappel(), '', 'tout de suite : rien');
select essai.vieillir('2 hours 50 minutes');
select public.noter_visiteur(:A, 'panier', array['rl_2', 'rl_1']) as r \gset
select essai.vieillir('20 minutes');
create or replace function public.heure_de_prevenir(quand timestamptz default now()) returns boolean
language sql stable set search_path = public as $$ select false $$;
select essai.egal(essai.rappel(), '', 'la nuit : rien, même appelée à la main');
create or replace function public.heure_de_prevenir(quand timestamptz default now()) returns boolean
language sql stable set search_path = public as $$ select true $$;
select public.relances_a_envoyer() as lot \gset
select essai.egal(:'lot'::jsonb -> 0 ->> 'genre', 'panier', 'trois heures après (le même panier redit ne repousse rien)');
select essai.egal(:'lot'::jsonb -> 0 ->> 'combien', '2', '… avec le nombre d''articles');
select essai.egal(essai.rappel(), '', 'une seule fois');
select essai.vieillir('1 day');
select essai.egal(essai.rappel(), 'panier:rl_1', 'le lendemain : le dernier rappel');
select essai.vieillir('1 day');
select essai.egal(essai.rappel(), '', '… et plus jamais pour ce panier');
delete from public.envois_visiteurs;
select public.noter_visiteur(:A, 'panier', array['rl_2']) as r \gset
select essai.vieillir('4 hours');
update public.produits set stock = 0 where id = 'rl_2';
select essai.egal(essai.rappel(), '', 'épuisé : on n''en parle pas');
update public.produits set stock = 5 where id = 'rl_2';
select public.noter_visiteur(:A, 'achat', array['rl_2']) as r \gset
select essai.egal(essai.rappel(), '', 'acheté : plus aucun rappel');
select public.noter_visiteur(:A, 'panier', array['rl_2']) as r \gset
select essai.vieillir('4 hours');
select public.noter_visiteur(:A, 'panier', '{}') as r \gset
select essai.egal(essai.rappel(), '', 'vidé : non plus');

select essai.titre('4. La baisse de prix');
delete from public.gouts_visiteurs; delete from public.envois_visiteurs;
select public.noter_visiteur(:A, 'vu', array['rl_1']) as r \gset
update public.produits set prix = 9600, modifie_le = now() - interval '1 hour' where id = 'rl_1';
select essai.egal(essai.rappel(), '', '4 % : trop peu');
update public.produits set prix = 8000, modifie_le = now() where id = 'rl_1';
select essai.egal(essai.rappel(), '', 'à l''instant : on laisse le temps de corriger');
update public.produits set modifie_le = now() - interval '1 hour', en_pause = true where id = 'rl_1';
select essai.egal(essai.rappel(), '', 'non disponible : rien');
update public.produits set en_pause = false where id = 'rl_1';
select public.relances_a_envoyer() as lot \gset
select essai.egal((:'lot'::jsonb -> 0 ->> 'prix_avant') || '>' || (:'lot'::jsonb -> 0 ->> 'prix'), '10000>8000', 'annoncée, avec les deux vrais prix');
select essai.vieillir('1 day');
select essai.egal(essai.rappel(), '', 'le même prix ne se redit pas');
update public.produits set prix = 7000 where id = 'rl_1';
select essai.egal(essai.rappel(), 'baisse:rl_1', 'une nouvelle baisse, si');

select essai.titre('5. La recherche sans résultat');
delete from public.gouts_visiteurs; delete from public.envois_visiteurs;
select public.noter_visiteur(:A, 'recherche', array['  Écran   GAMER ']) as r \gset
select essai.egal((select quoi from public.gouts_visiteurs where visiteur = :A), 'ecran gamer', 'gardée sans accents ni majuscules');
select essai.vieillir('2 days');
insert into public.produits (id, boutique_id, nom, prix, stock, code, cree_le) values
  ('rl_3', 'bou_rl', 'Écran bureau', 50000, 2, 'RL4', now() - interval '1 day');
select essai.egal(essai.rappel(), '', 'un seul des deux mots : ce n''est pas ce qui était cherché');
insert into public.produits (id, boutique_id, nom, prix, stock, code, cree_le) values
  ('rl_4', 'bou_rl', 'Écran incurvé Gamer 27', 90000, 2, 'RL5', now() - interval '1 day');
select essai.egal(essai.rappel(), 'recherche:rl_4', 'tous les mots, arrivé après : annoncé');
select essai.vieillir('1 day');
select essai.egal(essai.rappel(), '', 'une seule fois');

select essai.titre('6. La promesse : un par jour, trois par semaine');
delete from public.gouts_visiteurs; delete from public.envois_visiteurs;
select public.noter_visiteur(:A, 'vu', array['rl_1', 'rl_2']) as r \gset
update public.produits set prix = 6000, modifie_le = now() - interval '1 hour' where id = 'rl_1';
update public.produits set prix = 3000, modifie_le = now() - interval '1 hour' where id = 'rl_2';
select essai.verifie(essai.rappel() like 'baisse:%', 'le premier part');
select essai.egal(essai.rappel(), '', 'le second attend demain');
select essai.vieillir('1 day');
select essai.verifie(essai.rappel() like 'baisse:%', 'il part le lendemain');
select essai.vieillir('1 day');
insert into public.envois_visiteurs (visiteur, genre, envoye_le) values (:A, 'baisse', now() - interval '3 days');
update public.produits set prix = 1000 where id in ('rl_1', 'rl_2');
select essai.egal(essai.rappel(), '', 'trois dans la semaine : plus rien');
select essai.vieillir('5 days');
select public.relances_a_envoyer() as lot \gset
select essai.egal(jsonb_array_length(:'lot'::jsonb), 1, 'la semaine passée, ça reprend');
select (:'lot'::jsonb -> 0 ->> 'id') as un \gset
select public.relances_ratees(array[:'un'::bigint]);
select essai.egal(essai.rappel(), '', 'pas parti : on n''insiste pas tout de suite');
select essai.vieillir('2 hours 1 minute');
select essai.verifie(essai.rappel() <> '', '… deux heures après, il repart');

select essai.titre('7. Le retour en stock, le crédit SMS, l''oubli');
update public.produits set stock = 3, en_pause = true where id = 'rl_2';
select public.attendre_produit(:A, 'rl_2') as r \gset
select essai.egal(public.retours_a_envoyer(), '[]'::jsonb, '« Non disponible » par son vendeur : pas annoncé comme revenu');
update public.produits set en_pause = false where id = 'rl_2';
select essai.egal(jsonb_array_length(public.retours_a_envoyer()), 1, 'remis en vente : annoncé');
delete from public.alertes_securite where genre = 'credit_sms';
select essai.verifie(public.signaler_credit_sms(), 'crédit SMS épuisé : l''alerte part');
select essai.verifie(not public.signaler_credit_sms(), '… une par heure, pas à chaque client');
select essai.verifie(exists (select 1 from public.notifications where type = 'alerte_securite' and titre = 'Crédit SMS épuisé' and sonne),
  '… et sonne chez les superadministrateurs');
update public.gouts_visiteurs set vu_le = now() - interval '91 days' where visiteur = :A;
select public.menage_gouts();
select essai.egal((select count(*)::int from public.gouts_visiteurs where visiteur = :A), 0, 'après 90 jours : oublié');

:vraie_heure;
drop function essai.rappel(); drop function essai.vieillir(interval);
delete from public.notifications where type = 'alerte_securite' and titre = 'Crédit SMS épuisé';
delete from public.alertes_securite where genre = 'credit_sms';
delete from public.visiteurs_push where cle = :A;
delete from public.produits where boutique_id = 'bou_rl';
select essai.devenir('11111111-1111-1111-1111-111111111111');
delete from public.boutiques where id = 'bou_rl';
select essai.personne();
