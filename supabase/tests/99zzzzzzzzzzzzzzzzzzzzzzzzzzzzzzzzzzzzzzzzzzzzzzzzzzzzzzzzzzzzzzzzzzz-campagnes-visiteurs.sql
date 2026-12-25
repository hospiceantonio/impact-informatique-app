-- =========================================================
-- Les campagnes, leurs résultats, les recherches vaines (4.17.0)
--
-- Ce qu'on prouve :
--   1. seul le superadministrateur compose, arrête et lit ;
--   2. une campagne ne part qu'à ceux qui acceptent les offres, et un
--      rayon qu'à ceux qui l'ont regardé ; supprimé, à personne ;
--   3. une par jour, trois par semaine, rappels compris ; jamais la nuit,
--      jamais deux fois, jamais après l'arrêt ;
--   4. ouvertures et ventes : la vraie somme, une seule fois, sans dire qui ;
--   5. recherches vaines : comptées, sans numéro ni adresse.
-- =========================================================

\set ON_ERROR_STOP on
\set QUIET on
\pset tuples_only on
\pset format unaligned
set client_min_messages = notice;
\set A '''cccccccccccccccccccccccccccccccccccc'''
\set B '''dddddddddddddddddddddddddddddddddddd'''
\set SUP '''11111111-1111-1111-1111-111111111111'''

select essai.titre('Le décor');
insert into public.categories (id, nom) values ('cat_cp', 'Rayon campagne'), ('cat_cq', 'Autre rayon');
-- Le rayon d'un produit suit le secteur de sa boutique.
insert into public.boutiques (id, nom, actif, categorie_id) values
  ('bou_cp', 'Boutique campagnes', true, 'cat_cp'), ('bou_cq', 'Boutique lampes', true, 'cat_cq');
insert into public.produits (id, boutique_id, nom, prix, stock) values
  ('cp_1', 'bou_cp', 'Ventilateur', 10000, 5), ('cp_2', 'bou_cq', 'Lampe', 4000, 0);
select pg_get_functiondef('public.heure_de_prevenir(timestamptz)'::regprocedure) as vraie_heure \gset
create or replace function public.heure_de_prevenir(quand timestamptz default now()) returns boolean
language sql stable set search_path = public as $$ select true $$;
select essai.personne();
select public.declarer_visiteur(:A, 'android', 'jeton-campagne-00000000a', '', '', 'fr', true) as r \gset
select public.declarer_visiteur(:B, 'android', 'jeton-campagne-00000000b', '', '', 'fr', false) as r \gset
select public.regler_gouts(:A, true) as r \gset
select public.regler_gouts(:B, true) as r \gset
create or replace function essai.campagnes() returns text language sql as $$
  select coalesce(string_agg((x ->> 'titre') || '>' || right(x ->> 'adresse', 1), ',' order by x ->> 'adresse'), '')
    from jsonb_array_elements(public.campagnes_a_envoyer()) x $$;
create or replace function essai.demain() returns void language sql as $$
  update public.envois_visiteurs set envoye_le = envoye_le - interval '1 day' $$;
delete from public.envois_visiteurs;

select essai.titre('1. Qui compose');
set role anon;
select essai.refuse($$select public.creer_campagne('Titre', 'Corps', 'tous', null, 'accueil', '')$$, 'un visiteur ne compose pas');
select essai.refuse($$select public.campagnes_a_envoyer()$$, 'ni ne fait sortir les adresses');
select essai.refuse($$select public.noter_envois('[]')$$, 'ni n''invente un envoi');
select essai.refuse($$select * from public.suivis_push$$, 'ni ne lit le suivi');
select essai.refuse($$select * from public.campagnes_push$$, 'ni les campagnes');
select essai.refuse($$select * from public.recherches_vides$$, 'ni les recherches');
reset role;
set role authenticated;
select essai.refuse($$select public.campagnes_liste()$$, 'un compte sans rang ne lit pas les campagnes');
select essai.refuse($$select public.resultats_push(30)$$, 'ni les résultats');
select essai.refuse($$select public.creer_campagne('Titre', 'Corps', 'tous', null, 'accueil', '')$$, 'ni ne compose');
select essai.refuse($$select public.arreter_campagne(1)$$, 'ni n''arrête');
select essai.devenir(:SUP); select essai.egal((select categorie_id from public.produits where id = 'cp_1'), 'cat_cp', 'le décor est juste');
set role authenticated;
select essai.refuse($$select public.creer_campagne('T', 'Corps', 'tous', null, 'accueil', '')$$, 'un titre trop court');
select essai.refuse($$select public.creer_campagne('Titre', repeat('x', 161), 'tous', null, 'accueil', '')$$, 'un message trop long');
select essai.refuse($$select public.creer_campagne('Titre', 'Corps', 'categorie', 'inconnu', 'accueil', '')$$, 'un rayon inconnu');
select essai.refuse($$select public.creer_campagne('Titre', 'Corps', 'tous', null, 'produit', 'cp_2')$$, 'un produit épuisé');
select essai.refuse($$select public.creer_campagne('Titre', 'Corps', 'tous', null, 'ailleurs', '')$$, 'une page inconnue');
select essai.refuse($$select public.creer_campagne('Titre', 'Corps', 'tous', null, 'accueil', '', now() + interval '31 days')$$, 'trop loin');
select essai.egal(public.apercu_campagne('tous') ->> 'vises', '1', 'aperçu : une seule personne accepte les offres');
select essai.egal(public.apercu_campagne('categorie', 'cat_cp') ->> 'vises', '0', 'et personne n''a regardé ce rayon');
reset role;

select essai.titre('2. À qui elle part');
select public.noter_visiteur(:A, 'vu', array['cp_1']) as r \gset
select public.noter_visiteur(:B, 'vu', array['cp_1']) as r \gset
select public.creer_campagne('Rayon', 'Des ventilateurs', 'categorie', 'cat_cp', 'categorie', 'cat_cp') as c1 \gset
select essai.refuse($$select public.creer_campagne('Rayon', 'Des ventilateurs', 'categorie', 'cat_cp', 'categorie', 'cat_cp')$$, 'deux touchers : une seule campagne');
create or replace function public.heure_de_prevenir(quand timestamptz default now()) returns boolean
language sql stable set search_path = public as $$ select false $$;
select essai.egal(essai.campagnes(), '', 'la nuit : rien');
create or replace function public.heure_de_prevenir(quand timestamptz default now()) returns boolean
language sql stable set search_path = public as $$ select true $$;
select essai.egal(essai.campagnes(), 'Rayon>a', 'qui a regardé ce rayon ET accepte les offres : lui seul');
select essai.demain();
select essai.egal(essai.campagnes(), '', 'une seule fois par personne');
select public.creer_campagne('Autre', 'Des lampes', 'categorie', 'cat_cq', 'accueil', '') as c2 \gset
select essai.egal(essai.campagnes(), '', 'un rayon qu''il n''a pas regardé : rien');
delete from public.produits where id = 'cp_2'; delete from public.boutiques where id = 'bou_cq';
delete from public.categories where id = 'cat_cq';
select essai.egal(essai.campagnes(), '', 'rayon supprimé : personne, et surtout pas tout le monde');
select public.creer_campagne('Plus tard', 'Demain', 'tous', null, 'promos', '', now() + interval '1 day') as c3 \gset
select essai.egal(essai.campagnes(), '', 'prévue demain : pas aujourd''hui');
select essai.refuse($$select public.creer_campagne('Quatrième', 'Corps', 'tous', null, 'accueil', '')$$, 'trois à la fois au plus');
select essai.verifie(public.arreter_campagne(:c2) and public.arreter_campagne(:c1), 'arrêtées');
select essai.verifie(not public.arreter_campagne(:c1), 'déjà arrêtée : dit');

select essai.titre('3. La promesse');
delete from public.envois_visiteurs;
insert into public.envois_visiteurs (visiteur, genre) values (:A, 'baisse');
update public.campagnes_push set debut_le = now() where id = :c3;
select essai.egal(essai.campagnes(), '', 'un rappel déjà reçu aujourd''hui : elle attend');
select essai.demain();
select essai.egal(essai.campagnes(), 'Plus tard>a', '… et part le lendemain');
select public.noter_visiteur(:A, 'panier', array['cp_1']) as r \gset
update public.visiteurs_push set panier_le = now() - interval '4 hours' where cle = :A;
select essai.egal(public.relances_a_envoyer(), '[]'::jsonb, 'une campagne aujourd''hui : le rappel attend aussi');
select public.creer_campagne('Produit', 'Il souffle', 'tous', null, 'produit', 'cp_1') as c4 \gset
delete from public.envois_visiteurs;
insert into public.envois_visiteurs (visiteur, genre, envoye_le)
  select :A, 'baisse', now() - make_interval(days => n) from generate_series(1, 3) n;
select essai.egal(essai.campagnes(), '', 'trois dans la semaine : rien');
delete from public.envois_visiteurs;
select public.arreter_campagne(:c3) as r \gset
update public.produits set stock = 0 where id = 'cp_1';
select essai.egal(essai.campagnes(), '', 'produit épuisé entre-temps : on ne l''annonce plus');
update public.produits set stock = 5 where id = 'cp_1';
select essai.egal(essai.campagnes(), 'Produit>a', 'revenu : elle part');
select public.relances_ratees(array(select id from public.envois_visiteurs));
select essai.egal(essai.campagnes(), '', 'pas partie : on n''insiste pas tout de suite');
update public.envois_visiteurs set envoye_le = now() - interval '3 hours';
select essai.egal(essai.campagnes(), 'Produit>a', '… puis elle repart');

select essai.titre('4. Ouvertures et ventes');
\set J '''00000000-0000-4000-8000-00000000c0de'''
\set K '''00000000-0000-4000-8000-00000000beef'''
select public.noter_envois(jsonb_build_array(jsonb_build_object('jeton', :J, 'genre', 'campagne', 'campagne', :c4),
  jsonb_build_object('jeton', :K, 'genre', 'panier')));
set session_replication_role = replica;
insert into public.commandes (id, numero, client_tel, total, etat, cree_le) values
  ('cp_avant', 'CP-1', '97', 9000, 'payee', now() - interval '1 day'), ('cp_paye', 'CP-2', '97', 21000, 'payee', now()),
  ('cp_du', 'CP-3', '97', 21000, 'a_payer', now());
insert into public.commande_lignes (id, commande_id, boutique_id, nom, prix, quantite, etat) values
  ('cpl_0', 'cp_avant', 'bou_cp', 'V', 9000, 1, 'nouvelle'), ('cpl_1', 'cp_paye', 'bou_cp', 'V', 10000, 2, 'nouvelle'),
  ('cpl_2', 'cp_paye', 'bou_cp', 'L', 4000, 1, 'annulee'), ('cpl_3', 'cp_du', 'bou_cp', 'V', 10000, 2, 'nouvelle');
set session_replication_role = origin;
select essai.personne(); set role anon;
select essai.verifie(not public.noter_vente_push(:J, 'cp_paye'), 'pas ouverte : pas de vente');
select essai.verifie(public.noter_ouverture(:J), 'ouverte');
select essai.verifie(public.noter_ouverture(:J), '… deux fois : comptée une');
select essai.verifie(not public.noter_ouverture(gen_random_uuid()), 'un numéro inventé ne compte pas');
select essai.verifie(not public.noter_vente_push(:J, 'cp_avant'), 'une commande d''avant l''ouverture');
select essai.verifie(not public.noter_vente_push(:J, 'cp_du'), 'une commande pas payée');
select essai.verifie(public.noter_vente_push(:J, 'cp_paye'), 'payée après l''ouverture : une vente');
select essai.verifie(not public.noter_vente_push(:J, 'cp_paye'), '… une seule fois');
reset role; select essai.devenir(:SUP);
select x as l from jsonb_array_elements(public.campagnes_liste()) x where (x ->> 'id')::bigint = :c4 \gset
select essai.egal(:'l'::jsonb ->> 'etat' || '/' || (:'l'::jsonb ->> 'envoyees') || '/' || (:'l'::jsonb ->> 'ouvertes') || '/' ||
  (:'l'::jsonb ->> 'ventes') || '/' || (:'l'::jsonb ->> 'montant'), 'en_cours/1/1/1/20000', 'le montant de la base, sans la livraison ni l''annulé');
select essai.egal((select string_agg(x ->> 'genre' || (x ->> 'envoyees') || (x ->> 'ouvertes'), ',' order by x ->> 'genre')
  from jsonb_array_elements(public.resultats_push(30) -> 'genres') x), 'campagne11,panier10', 'par sorte de notification');
select essai.egal((select count(*)::int from information_schema.columns where table_schema = 'public' and table_name = 'suivis_push'
  and column_name in ('visiteur', 'cle', 'adresse', 'commande_id', 'client_id')), 0, 'le suivi ne sait pas à qui');

select essai.titre('5. Les recherches vaines');
select essai.personne(); set role anon;
select public.noter_recherche_vide('  Écran   GAMER ');
select public.noter_recherche_vide('ecran gamer');
select public.noter_recherche_vide('01 97 00 00 00');
select public.noter_recherche_vide('awa@exemple.bj');
select public.noter_recherche_vide('ab');
reset role; select essai.devenir(:SUP);
select essai.egal((select string_agg(x ->> 'mots' || '=' || (x ->> 'fois'), ',') from jsonb_array_elements(public.resultats_push(7) -> 'recherches') x),
  'ecran gamer=2', 'accents et majuscules ensemble ; ni numéro, ni adresse');

:vraie_heure;
drop function essai.campagnes(); drop function essai.demain();
delete from public.recherches_vides; delete from public.suivis_push; delete from public.campagnes_push;
delete from public.visiteurs_push where cle in (:A, :B);
set session_replication_role = replica;
delete from public.commande_lignes where commande_id like 'cp\_%'; delete from public.commandes where id like 'cp\_%';
set session_replication_role = origin;
delete from public.produits where boutique_id = 'bou_cp';
delete from public.boutiques where id = 'bou_cp';
delete from public.categories where id = 'cat_cp';
select essai.personne();
