-- =========================================================
-- Les visiteurs joignables : des notifications sans compte (4.15.0)
--
-- Ce qu'on prouve :
--   1. un visiteur SANS COMPTE déclare son appareil avec sa clé ; une
--      adresse qui n'est pas celle d'un service de notification est
--      refusée ; les tables ne se lisent pas ;
--   2. les offres : rien sans un « oui » ; redonner son adresse ne change
--      pas le choix ;
--   3. « Me prévenir » : noté, retiré, 30 au plus, jamais sur un produit
--      masqué ; la clé d'un autre ne donne rien ;
--   4. l'envoi : seulement quand le produit est VRAIMENT disponible, une
--      seule fois, jamais la nuit ; un raté repart, trois essais ;
--   5. seul le serveur envoie ; « Ne plus rien recevoir » efface tout ;
--      le ménage oublie les vieilles demandes.
-- =========================================================

\set ON_ERROR_STOP on
\set QUIET on
\pset tuples_only on
\pset format unaligned
set client_min_messages = notice;

\set A '''aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa'''
\set B '''bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb'''

select essai.titre('Le décor : une boutique ouverte, un produit épuisé');
insert into public.boutiques (id, nom, actif) values ('bou_vj', 'Boutique joignable', true) on conflict (id) do nothing;
insert into public.produits (id, boutique_id, nom, prix, stock, code)
values ('prod_vj', 'bou_vj', 'Clavier épuisé', 5000, 0, 'VJ0001'),
       ('prod_vj_m', 'bou_vj', 'Masqué', 5000, 0, 'VJ0002')
on conflict (id) do nothing;
update public.produits set masque = true where id = 'prod_vj_m';
-- L'heure des essais ne doit rien changer : il fait jour.
select pg_get_functiondef('public.heure_de_prevenir(timestamptz)'::regprocedure) as vraie_heure \gset
select essai.verifie(public.heure_de_prevenir('2026-12-25 08:00+01'), '8 h au Bénin : on peut prévenir');
select essai.verifie(public.heure_de_prevenir('2026-12-25 19:59+01'), '19 h 59 : encore');
select essai.verifie(not public.heure_de_prevenir('2026-12-25 20:00+01'), '20 h : plus rien');
select essai.verifie(not public.heure_de_prevenir('2026-12-25 07:59+01'), '7 h 59 : pas encore');
create or replace function public.heure_de_prevenir(quand timestamptz default now()) returns boolean
language sql stable set search_path = public as $$ select true $$;

select essai.titre('1. Un visiteur sans compte déclare son appareil');
select essai.personne(); set role anon;
select public.declarer_visiteur(:A, 'web', 'https://fcm.googleapis.com/fcm/send/visiteur-a', repeat('B', 87), repeat('a', 22), 'en') as r \gset
select essai.egal(:'r'::jsonb, '{"attentes": [], "bons_plans": false}'::jsonb, 'déclaré, sans rien accepter de plus');
select public.declarer_visiteur(:B, 'android', 'jeton-firebase-du-visiteur-b-0001') as r \gset
select essai.verifie(:'r' <> '', 'un téléphone Android aussi');
select essai.refuse($$select public.declarer_visiteur(repeat('c', 36), 'web', 'https://exemple.bj/recoit-tout-ce-qui-passe', repeat('B', 87), repeat('a', 22))$$,
  'une adresse quelconque : le serveur n''ira pas y écrire');
select essai.refuse($$select public.declarer_visiteur(repeat('c', 36), 'web', 'https://fcm.googleapis.com.pirate.bj/fcm/send/x', repeat('B', 87), repeat('a', 22))$$,
  'ni une adresse déguisée');
select essai.refuse($$select public.declarer_visiteur(repeat('c', 36), 'web', 'https://fcm.googleapis.com@pirate.bj/fcm/send/x', repeat('B', 87), repeat('a', 22))$$,
  'ni celle-là');
select essai.refuse($$select public.declarer_visiteur('court', 'android', 'jeton-firebase-du-visiteur-c-0001')$$, 'une clé trop courte');
select essai.refuse($$select * from public.visiteurs_push$$, 'la table ne se lit pas');
select essai.refuse($$select * from public.attentes_stock$$, 'les demandes non plus');
reset role;
select essai.egal((select langue from public.visiteurs_push where cle = :A), 'en', 'sa langue est retenue');
set role anon;
select public.declarer_visiteur(repeat('d', 36), 'android', 'jeton-firebase-du-visiteur-b-0001') as r \gset
reset role;
select essai.egal((select count(*)::int from public.visiteurs_push where adresse = 'jeton-firebase-du-visiteur-b-0001'), 1,
  'le même téléphone sous une clé neuve : une seule déclaration');
set role anon;
select public.declarer_visiteur(:B, 'android', 'jeton-firebase-du-visiteur-b-0001') as r \gset

select essai.titre('2. Les offres : un « oui », sinon rien');
select public.regler_visiteur(:A, true) as r \gset
select essai.egal((:'r'::jsonb ->> 'bons_plans'), 'true', 'accepté');
select public.declarer_visiteur(:A, 'web', 'https://fcm.googleapis.com/fcm/send/visiteur-a2', repeat('B', 87), repeat('a', 22)) as r \gset
select essai.egal((:'r'::jsonb ->> 'bons_plans'), 'true', 'une nouvelle adresse ne change pas le choix');
reset role;
select essai.verifie((select bons_plans_le is not null from public.visiteurs_push where cle = :A), 'la date de l''accord est gardée');
set role anon;
select public.regler_visiteur(:A, false) as r \gset
select essai.egal((:'r'::jsonb ->> 'bons_plans'), 'false', 'refusé');

select essai.titre('3. « Me prévenir »');
select public.attendre_produit(:A, 'prod_vj') as r \gset
select essai.egal(:'r'::jsonb -> 'attentes', '["prod_vj"]'::jsonb, 'noté');
select public.attendre_produit(:A, 'prod_vj', false) as r \gset
select essai.egal(:'r'::jsonb -> 'attentes', '[]'::jsonb, 'retiré');
select public.attendre_produit(:A, 'prod_vj') as r \gset
select public.attendre_produit(:B, 'prod_vj') as r \gset
select essai.verifie(public.attendre_produit(repeat('e', 36), 'prod_vj') is null, 'une clé inconnue ne note rien');
select essai.refuse($$select public.attendre_produit(repeat('a', 36), 'prod_vj_m')$$, 'un produit masqué');
select essai.refuse($$select public.attendre_produit(repeat('a', 36), 'prod_nulle_part')$$, 'un produit inconnu');
reset role;
insert into public.produits (id, boutique_id, nom, prix, stock, code)
select 'prod_vj_' || n, 'bou_vj', 'Lot ' || n, 100, 0, 'VJL' || n from generate_series(1, 30) n;
insert into public.attentes_stock (visiteur, produit_id) select :A, 'prod_vj_' || n from generate_series(1, 29) n;
set role anon;
select essai.refuse($$select public.attendre_produit(repeat('a', 36), 'prod_vj_30')$$, 'le trente et unième');
reset role;
delete from public.attentes_stock where produit_id like 'prod_vj\__%';

select essai.titre('4. L''envoi : seulement quand il est vraiment revenu, une fois');
select essai.egal(public.retours_a_envoyer(), '[]'::jsonb, 'toujours épuisé : rien');
update public.produits set stock = 3, sur_commande = true where id = 'prod_vj';
select essai.egal(public.retours_a_envoyer(), '[]'::jsonb, 'sur commande : ce n''est pas un retour en stock');
update public.produits set sur_commande = false, appro_le = current_date + 5 where id = 'prod_vj';
select essai.egal(public.retours_a_envoyer(), '[]'::jsonb, 'encore en approvisionnement : rien');
update public.produits set appro_le = null, masque = true where id = 'prod_vj';
select essai.egal(public.retours_a_envoyer(), '[]'::jsonb, 'masqué : rien');
update public.produits set masque = false where id = 'prod_vj';
select essai.devenir('11111111-1111-1111-1111-111111111111');
update public.boutiques set actif = false where id = 'bou_vj';
select essai.personne();
select essai.egal(public.retours_a_envoyer(), '[]'::jsonb, 'boutique fermée : rien');
select essai.devenir('11111111-1111-1111-1111-111111111111');
update public.boutiques set actif = true where id = 'bou_vj';
select essai.personne();
create or replace function public.heure_de_prevenir(quand timestamptz default now()) returns boolean
language sql stable set search_path = public as $$ select false $$;
select essai.egal(public.retours_a_envoyer(), '[]'::jsonb, 'la nuit : rien, même si on l''appelle à la main');
create or replace function public.heure_de_prevenir(quand timestamptz default now()) returns boolean
language sql stable set search_path = public as $$ select true $$;
select public.retours_a_envoyer() as lot \gset
select essai.egal(jsonb_array_length(:'lot'::jsonb), 2, 'revenu : les deux visiteurs, d''un coup');
select essai.egal((select x ->> 'adresse' from jsonb_array_elements(:'lot'::jsonb) x where x ->> 'canal' = 'web'),
  'https://fcm.googleapis.com/fcm/send/visiteur-a2', '… à la dernière adresse donnée');
select essai.egal((select x ->> 'nom' from jsonb_array_elements(:'lot'::jsonb) x limit 1), 'Clavier épuisé', '… avec le nom du produit');
select essai.egal(public.retours_a_envoyer(), '[]'::jsonb, 'un second appel ne renvoie rien');
select essai.egal(public.etat_visiteur(:A) -> 'attentes', '[]'::jsonb, 'la demande est faite : elle quitte sa liste');
select (:'lot'::jsonb -> 0 ->> 'id') as un \gset
select public.retours_rates(array[:'un'::bigint]);
select essai.egal(jsonb_array_length(public.retours_a_envoyer()), 1, 'un envoi raté repart');
select public.retours_rates(array[:'un'::bigint]);
select essai.egal(jsonb_array_length(public.retours_a_envoyer()), 1, '… une troisième fois');
select public.retours_rates(array[:'un'::bigint]);
select essai.egal(public.retours_a_envoyer(), '[]'::jsonb, '… et on s''arrête là');

select essai.titre('5. Qui envoie, et l''oubli');
set role anon;
select essai.refuse($$select public.retours_a_envoyer()$$, 'un visiteur ne fait pas sortir les adresses');
select essai.refuse($$select public.visiteur_mort('jeton-firebase-du-visiteur-b-0001')$$, 'ni n''oublie l''appareil d''un autre');
select essai.refuse($$select public.prevenir_retours()$$, 'ni ne déclenche l''envoi');
reset role;
select public.visiteur_mort('jeton-firebase-du-visiteur-b-0001');
select essai.egal((select count(*)::int from public.visiteurs_push where cle = :B), 0, 'un téléphone disparu est oublié');
set role anon;
select public.attendre_produit(:A, 'prod_vj_1') as r \gset
select essai.verifie(public.oublier_visiteur(:A), '« Ne plus rien recevoir »');
reset role;
select essai.egal((select count(*)::int from public.attentes_stock where visiteur = :A), 0, 'ses demandes s''effacent avec lui');
insert into public.visiteurs_push (cle, canal, adresse, vu_le) values
  (:A, 'android', 'jeton-vieux-vieux-vieux-0001', now() - interval '200 days'),
  (:B, 'android', 'jeton-recent-recent-0002', now());
insert into public.attentes_stock (visiteur, produit_id, cree_le) values (:B, 'prod_vj', now() - interval '91 days'), (:B, 'prod_vj_1', now());
select public.menage_visiteurs();
select essai.egal((select string_agg(cle, ',') from public.visiteurs_push where cle in (:A, :B)), :B, 'pas revu depuis six mois : oublié');
select essai.egal((select string_agg(produit_id, ',') from public.attentes_stock where visiteur = :B), 'prod_vj_1', 'une demande de plus de 90 jours : effacée');

:vraie_heure;
delete from public.visiteurs_push where cle in (:A, :B);
delete from public.produits where boutique_id = 'bou_vj';
select essai.devenir('11111111-1111-1111-1111-111111111111');
delete from public.boutiques where id = 'bou_vj';
select essai.personne();
