-- =========================================================
-- « Je suis en live » : le vendeur annonce son live (4.12.0)
--
-- Ce qu'on prouve :
--   1. le compte TikTok d'un vendeur : lui-même le règle, ou BIZZOO ; un
--      autre vendeur, un visiteur, non ; seule une adresse TikTok passe ;
--   2. le vendeur annonce : la boutique annoncée est celle où il vend,
--      le lien est celui de SON compte ; sans compte TikTok, sans
--      produit, pas validé : refusé ;
--   3. un seul live à la fois par boutique : un second vendeur attend ;
--      le sien redemandé ne se réannonce pas ; il arrête le sien, pas
--      celui d'un autre ;
--   4. trois lives par vingt-quatre heures pour la BOUTIQUE, tous
--      vendeurs et administrateur confondus ;
--   5. il vend dans deux boutiques : il doit choisir ;
--   6. les clients voient le live comme un live de la boutique.
-- =========================================================

\set ON_ERROR_STOP on
\set QUIET on
\pset tuples_only on
\pset format unaligned
set client_min_messages = notice;

\set SUP '''11111111-1111-1111-1111-111111111111'''
\set V1  '''c7c7c7c7-0000-0000-0000-000000000001'''
\set V2  '''c7c7c7c7-0000-0000-0000-000000000002'''
\set V3  '''11fe11fe-0000-0000-0000-000000000003'''

select essai.titre('Le décor : une boutique à vendeurs multiples, trois vendeurs');
insert into auth.users (id, email) values (:V3::uuid, 'v3.live@essai.bj') on conflict do nothing;
select set_config('bizzoo.compte', 'oui', false) \gset
update public.profils set role = 'vendeur', actif = true, a_valider = false, boutique_id = null
 where id in (:V1::uuid, :V2::uuid, :V3::uuid);
select set_config('bizzoo.compte', '', false) \gset
select essai.devenir(:SUP::uuid); set role authenticated;
update public.boutiques set actif = true, nom = 'Marché Afi' where id = 'bou_vendeurs';
reset role; select essai.personne();
insert into public.produits (id, boutique_id, nom, prix, sous_categorie_id, stock, disponible) values
  ('prod_live_a', 'bou_vendeurs', 'Pagne du live', 5000, 'sc_hightech_accessoires', 10, true),
  ('prod_live_b', 'bou_vendeurs', 'Chaussure du live', 6000, 'sc_hightech_accessoires', 10, true)
on conflict (id) do nothing;
insert into public.produits_prive (produit_id, prix_grossiste, vendeur_id) values
  ('prod_live_a', 4000, :V1::uuid), ('prod_live_b', 5000, :V2::uuid)
on conflict (produit_id) do update set vendeur_id = excluded.vendeur_id;
update public.produits_prive set vendeur_id = null where vendeur_id in (:V1::uuid, :V2::uuid, :V3::uuid) and produit_id not in ('prod_live_a', 'prod_live_b');
select essai.egal((select vendeurs from public.boutiques where id = 'bou_vendeurs'), 'multiples', 'le décor : « Marché Afi » est à vendeurs multiples');
delete from public.lives_tiktok;
delete from public.vendeurs_tiktok;
select essai.verifie((select count(*) from public.produits_prive pp join public.produits p on p.id = pp.produit_id
                       where p.boutique_id = 'bou_vendeurs' and p.id in ('prod_live_a', 'prod_live_b') and pp.vendeur_id in (:V1::uuid, :V2::uuid)) = 2,
  'Afi (V1) et Boni (V2) ont chacun un produit dans « Marché Afi » ; V3 n''en a pas');

select essai.titre('1. Le compte TikTok d''un vendeur');
select essai.devenir(:V1::uuid); set role authenticated;
select public.regler_tiktok_vendeur(null, 'afi.pagnes') as t1 \gset
select essai.refuse($$select public.regler_tiktok_vendeur(null, 'https://site-pirate.com/voler')$$, 'une adresse qui n''est pas TikTok');
select essai.refuse($$select public.regler_tiktok_vendeur(null, 'https://tiktok.com.pirate.net/@afi')$$, 'une adresse qui imite TikTok');
select essai.refuse($$select public.regler_tiktok_vendeur(null, 'javascript:alert(1)')$$, 'un programme à la place d''un compte');
select essai.refuse($$select public.regler_tiktok_vendeur(null, '<script>x</script>')$$, 'une balise');
select essai.refuse(format($$select public.regler_tiktok_vendeur(%L, '@pirate')$$, 'c7c7c7c7-0000-0000-0000-000000000002'),
  'un vendeur règle le compte d''un autre vendeur');
select essai.refuse(format($$select public.tiktok_vendeur(%L)$$, 'c7c7c7c7-0000-0000-0000-000000000002'),
  'un vendeur lit le compte d''un autre vendeur');
select essai.refuse('select count(*) from public.vendeurs_tiktok', 'un vendeur lit la table');
select public.tiktok_vendeur() as lu \gset
reset role; select essai.personne();
select essai.egal(:'t1'::text, '@afi.pagnes', '« afi.pagnes » s''écrit « @afi.pagnes »');
select essai.egal(:'lu'::text, '@afi.pagnes', 'il relit le sien');
select essai.egal(public.tiktok_propre('@Afi_Pagnes.bj'), '@Afi_Pagnes.bj', 'un compte avec « @ »');
select essai.egal(public.tiktok_propre('www.tiktok.com/@afi'), 'https://www.tiktok.com/@afi', 'une adresse sans « https:// » la reçoit');
select essai.egal(public.tiktok_propre('https://vm.tiktok.com/ZMabc123/'), 'https://vm.tiktok.com/ZMabc123/', 'un lien court de TikTok');
select essai.verifie(public.tiktok_propre('http://www.tiktok.com/@afi') is null, 'sans « https » : refusé');
select essai.egal(public.tiktok_propre('   '), '', 'vide : pas de compte');
-- BIZZOO le règle pour lui (à la création du compte, ou après).
select essai.devenir(:SUP::uuid); set role authenticated;
select public.regler_tiktok_vendeur(:V2::uuid, 'https://www.tiktok.com/@boni.chaussures') as t2 \gset
select essai.refuse(format($$select public.regler_tiktok_vendeur(%L, '@x1')$$, '11111111-1111-1111-1111-111111111111'),
  'un compte TikTok de vendeur posé sur un compte qui n''est pas vendeur');
reset role; select essai.personne();
select essai.egal(:'t2'::text, 'https://www.tiktok.com/@boni.chaussures', 'le superadministrateur règle celui de Boni');
set role anon;
select essai.refuse($$select public.regler_tiktok_vendeur(null, '@x1')$$, 'un visiteur règle un compte TikTok');
select essai.refuse('select public.mon_live_vendeur()', 'un visiteur demande l''écran du vendeur');
select essai.refuse('select public.demarrer_live_vendeur()', 'un visiteur annonce un live');
reset role;

select essai.titre('2. « Je suis en live »');
select essai.devenir(:V1::uuid); set role authenticated;
select public.mon_live_vendeur() as avant \gset
select public.demarrer_live_vendeur() as live1 \gset
select public.mon_live_vendeur() as pendant \gset
reset role; select essai.personne();
select essai.egal(:'avant'::jsonb #>> '{boutiques,0,nom}', 'Marché Afi', 'son écran nomme la boutique où il vend');
select essai.egal(:'avant'::jsonb #>> '{boutiques,0,restant}', '3', '… et les trois annonces du jour');
select essai.egal(:'live1'::jsonb ->> 'nom', 'Marché Afi', 'le live annoncé est celui de la BOUTIQUE');
select essai.egal(:'live1'::jsonb ->> 'lien', 'https://www.tiktok.com/@afi.pagnes', 'le lien est celui du compte TikTok du VENDEUR');
select essai.egal(:'live1'::jsonb ->> 'deja', 'false', 'un live neuf : la notification partira');
select essai.egal((:'pendant'::jsonb #>> '{boutiques,0,en_live}') || '/' || (:'pendant'::jsonb #>> '{boutiques,0,a_moi}'), 'true/true',
  'son écran le montre en live');
select essai.egal((select vendeur_id::text from public.lives_tiktok where id = (:'live1'::jsonb ->> 'id')::bigint), :V1,
  'le live porte le nom de qui l''a lancé');

select essai.titre('6. Les clients le voient comme un live de la boutique');
set role anon;
select essai.egal((select nom || ' → ' || lien from public.lives_en_cours() where boutique_id = 'bou_vendeurs'),
  'Marché Afi → https://www.tiktok.com/@afi.pagnes', 'le bandeau « En live » : la boutique, et la page TikTok du vendeur');
reset role;

select essai.titre('3. Un seul live à la fois par boutique');
select essai.devenir(:V1::uuid); set role authenticated;
select public.demarrer_live_vendeur() as encore \gset
reset role; select essai.personne();
select essai.egal(:'encore'::jsonb ->> 'deja', 'true', 'le sien redemandé : « déjà », pas de seconde notification');
select essai.devenir(:V2::uuid); set role authenticated;
select essai.refuse('select public.demarrer_live_vendeur()', 'Boni annonce pendant le live d''Afi');
select public.mon_live_vendeur() as vu_par_boni \gset
select public.arreter_live_vendeur() as arrete_par_boni \gset
reset role; select essai.personne();
select essai.egal((:'vu_par_boni'::jsonb #>> '{boutiques,0,en_live}') || '/' || (:'vu_par_boni'::jsonb #>> '{boutiques,0,a_moi}'), 'true/false',
  'l''écran de Boni dit qu''un live est en cours, et que ce n''est pas le sien');
select essai.egal(:'arrete_par_boni'::int, 0, 'Boni n''arrête pas le live d''Afi');
select essai.egal((select count(*)::int from public.lives_tiktok where boutique_id = 'bou_vendeurs' and fin is null), 1, '… il continue');
select essai.devenir(:V1::uuid); set role authenticated;
select public.arreter_live_vendeur() as arrete \gset
reset role; select essai.personne();
select essai.egal(:'arrete'::int, 1, 'Afi arrête le sien');
select essai.devenir(:V2::uuid); set role authenticated;
select public.demarrer_live_vendeur() as live2 \gset
reset role; select essai.personne();
select essai.egal(:'live2'::jsonb ->> 'lien', 'https://www.tiktok.com/@boni.chaussures', 'Boni annonce alors le sien, avec SON lien');
-- L'administrateur de la boutique garde la main : il arrête le live d'un vendeur.
select essai.devenir(:SUP::uuid); set role authenticated;
select public.arreter_live('bou_vendeurs') as par_admin \gset
reset role; select essai.personne();
select essai.egal(:'par_admin'::int, 1, 'l''enseigne peut arrêter le live d''un vendeur');

select essai.titre('4. Trois lives par vingt-quatre heures, pour la boutique');
select essai.devenir(:V1::uuid); set role authenticated;
select public.demarrer_live_vendeur() as live3 \gset
select public.arreter_live_vendeur() \gset x_
select essai.refuse('select public.demarrer_live_vendeur()', 'un quatrième live de la boutique dans la journée');
select public.mon_live_vendeur() as apres \gset
reset role; select essai.personne();
select essai.egal(:'apres'::jsonb #>> '{boutiques,0,restant}', '0', 'son écran dit qu''il n''en reste plus');
select essai.devenir(:V2::uuid); set role authenticated;
select essai.refuse('select public.demarrer_live_vendeur()', 'Boni non plus : la limite est celle de la boutique, pas du vendeur');
reset role; select essai.personne();
update public.lives_tiktok set debut = debut - interval '25 hours', fin = coalesce(fin, now()) - interval '25 hours';

select essai.titre('2 bis. Ce qui empêche d''annoncer');
select essai.devenir(:V3::uuid); set role authenticated;
select public.regler_tiktok_vendeur(null, '@codjo') \gset y_
select essai.refuse('select public.demarrer_live_vendeur()', 'un vendeur sans produit dans une boutique à vendeurs multiples');
reset role; select essai.personne();
delete from public.vendeurs_tiktok where vendeur_id = :V2::uuid;
select essai.devenir(:V2::uuid); set role authenticated;
select essai.refuse('select public.demarrer_live_vendeur()', 'un vendeur sans compte TikTok');
reset role; select essai.personne();
select set_config('bizzoo.compte', 'oui', false) \gset
update public.profils set a_valider = true where id = :V1::uuid;
select set_config('bizzoo.compte', '', false) \gset
select essai.devenir(:V1::uuid); set role authenticated;
select essai.refuse('select public.demarrer_live_vendeur()', 'un vendeur pas encore validé');
reset role; select essai.personne();
select set_config('bizzoo.compte', 'oui', false) \gset
update public.profils set a_valider = false where id = :V1::uuid;
select set_config('bizzoo.compte', '', false) \gset
select essai.devenir(:SUP::uuid); set role authenticated;
update public.boutiques set actif = false where id = 'bou_vendeurs';
reset role; select essai.personne();
select essai.devenir(:V1::uuid); set role authenticated;
select essai.refuse('select public.demarrer_live_vendeur()', 'la boutique est fermée aux clients');
reset role; select essai.personne();
select essai.devenir(:SUP::uuid); set role authenticated;
update public.boutiques set actif = true where id = 'bou_vendeurs';
reset role; select essai.personne();
select essai.devenir(:SUP::uuid); set role authenticated;
select essai.refuse('select public.demarrer_live_vendeur()', 'le superadministrateur passe par « Je suis en live » (il n''est pas vendeur)');
reset role; select essai.personne();

select essai.titre('5. Il vend dans deux boutiques : il choisit');
insert into public.boutiques (id, nom, secteur, devise, actif, ordre, categorie_id, vendeurs)
values ('bou_vendeurs_2', 'Marché Boni', 'Essai', 'FCFA', true, 97, 'cat_hightech', 'multiples') on conflict (id) do update set actif = true, vendeurs = 'multiples';
insert into public.produits (id, boutique_id, nom, prix, sous_categorie_id, stock, disponible)
values ('prod_v_live2', 'bou_vendeurs_2', 'Sandales', 4000, 'sc_hightech_accessoires', 10, true) on conflict (id) do nothing;
insert into public.produits_prive (produit_id, prix_grossiste, vendeur_id) values ('prod_v_live2', 3000, :V1::uuid)
on conflict (produit_id) do update set vendeur_id = excluded.vendeur_id;
select essai.devenir(:V1::uuid); set role authenticated;
select jsonb_array_length(public.mon_live_vendeur() -> 'boutiques') as nb \gset
select essai.refuse('select public.demarrer_live_vendeur()', 'il n''a pas dit laquelle');
select essai.refuse($$select public.demarrer_live_vendeur('bou_informatique')$$, 'il nomme une boutique où il ne vend pas');
select public.demarrer_live_vendeur('bou_vendeurs_2') as live5 \gset
reset role; select essai.personne();
select essai.egal(:'nb'::int, 2, 'son écran montre ses deux boutiques');
select essai.egal(:'live5'::jsonb ->> 'nom', 'Marché Boni', 'celle qu''il a choisie est annoncée');
select essai.egal((select count(*)::int from public.lives_tiktok where boutique_id = 'bou_vendeurs' and fin is null), 0,
  '… et l''autre boutique n''est pas en live');

select essai.titre('Le ménage');
delete from public.lives_tiktok;
delete from public.vendeurs_tiktok;
delete from public.produits_prive where produit_id in ('prod_v_live2', 'prod_live_a', 'prod_live_b');
delete from public.produits where id in ('prod_v_live2', 'prod_live_a', 'prod_live_b');
delete from public.boutiques where id = 'bou_vendeurs_2';
