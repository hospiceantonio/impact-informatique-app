-- =========================================================
-- La sécurité des visiteurs (4.9.0)
--
-- Ce qu'on prouve :
--   1. un visiteur sans compte n'a plus le droit d'écrire dans AUCUNE
--      table — et il lit, commande et note sa visite comme avant ; les
--      fonctions des règles de lecture lui restent ;
--   2. les demandes sont limitées par connexion : la dernière permise
--      passe, la suivante est refusée ; une autre connexion n'est pas
--      gênée ; hors de l'API rien n'est limité ; une visite en trop ne
--      se note pas, sans erreur ;
--   3. la limite atteinte alerte le superadministrateur, une fois par
--      heure ; personne d'autre ne lit les alertes ni les compteurs ;
--      l'adresse n'est écrite nulle part ;
--   4. un nouveau superadministrateur alerte les autres ;
--   5. un code de connexion raté cinq fois alerte.
-- =========================================================

\set ON_ERROR_STOP on
\set QUIET on
\pset tuples_only on
\pset format unaligned
set client_min_messages = notice;

\set SUP   '''5ec5ec00-0000-0000-0000-000000000001'''
\set MODO  '''5ec5ec00-0000-0000-0000-000000000002'''
\set SES   '''5ec5ec00-0000-0000-0000-0000000000aa'''

select essai.titre('Le décor : une boutique, un produit, un superadministrateur, un modérateur');
insert into public.boutiques (id, nom, secteur, devise, actif, ordre, categorie_id)
values ('bou_sec', 'BOUTIQUE SÛRE', 'Essai', 'FCFA', true, 95, 'cat_hightech') on conflict (id) do nothing;
insert into public.produits (id, boutique_id, nom, prix, sous_categorie_id, stock, disponible)
values ('prod_sec', 'bou_sec', 'Cadenas', 2000, 'sc_hightech_accessoires', 500, true)
on conflict (id) do update set stock = 500, disponible = true, masque = false;
insert into public.produits_prive (produit_id, prix_grossiste) values ('prod_sec', 1500)
on conflict (produit_id) do nothing;
insert into auth.users (id, email) values (:SUP::uuid, 'sup.securite@essai.bj'), (:MODO::uuid, 'modo.securite@essai.bj') on conflict do nothing;
select set_config('bizzoo.compte', 'oui', false) \gset
update public.profils set role = 'superadministrateur', actif = true, boutique_id = null where id = :SUP::uuid;
update public.profils set role = 'moderateur', actif = true, boutique_id = 'bou_sec' where id = :MODO::uuid;
select set_config('bizzoo.compte', '', false) \gset
delete from public.alertes_securite;
delete from public.debits;

select essai.titre('1. Un visiteur lit, il n''écrit pas');
select essai.egal((select count(*)::int from pg_class c join pg_namespace n on n.oid = c.relnamespace
   where n.nspname = 'public' and c.relkind in ('r', 'p')
     and (has_table_privilege('anon', c.oid, 'insert') or has_table_privilege('anon', c.oid, 'update')
          or has_table_privilege('anon', c.oid, 'delete') or has_table_privilege('anon', c.oid, 'truncate'))), 0,
  'aucune table où le visiteur garde un droit d''écrire');
create table public.essai_table_neuve (id int);
select essai.verifie(not has_table_privilege('anon', 'public.essai_table_neuve', 'insert'),
  'une table créée demain ne le lui donnera pas non plus');
select essai.verifie(has_table_privilege('authenticated', 'public.essai_table_neuve', 'insert'),
  '… et rien ne change pour les comptes connectés');
drop table public.essai_table_neuve;
select essai.verifie(has_table_privilege('anon', 'public.produits', 'select') and has_table_privilege('anon', 'public.boutiques', 'select'),
  'il lit toujours le catalogue');
select essai.egal((select count(*)::int from pg_proc p join pg_namespace n on n.oid = p.pronamespace
   where n.nspname = 'public' and p.proname in ('est_super', 'est_admin', 'role_courant', 'boutique_du_compte', 'peut_agir_sur', 'ma_commande', 'boutique_ouverte')
     and not has_function_privilege('anon', p.oid, 'execute')), 0,
  'les fonctions des règles de lecture lui restent');
set role anon;
select essai.verifie((select count(*) from public.produits where id = 'prod_sec') = 1, 'le visiteur lit un produit');
select essai.refuse($$insert into public.produits (id, boutique_id, nom, prix) values ('prod_pirate', 'bou_sec', 'Pirate', 1)$$, 'un visiteur ajoute un produit');
select essai.refuse($$update public.produits set prix = 1 where id = 'prod_sec'$$, 'un visiteur change un prix');
select essai.refuse($$delete from public.commandes$$, 'un visiteur efface les commandes');
select essai.refuse($$update public.profils set role = 'superadministrateur'$$, 'un visiteur se nomme superadministrateur');
select public.creer_commande(jsonb_build_object('nom', 'Sènami', 'tel', '97000001', 'adresse', 'Cadjèhoun'),
  '[{"produit_id":"prod_sec","quantite":1}]'::jsonb, '', false, false) as premiere \gset
select public.noter_visite('visiteursecurite', 'sessionsecurite1', 'web', 1, '[]'::jsonb, false, false);
reset role;
select essai.verifie((:'premiere'::jsonb ->> 'id') like 'cmd_%', 'le visiteur commande comme avant');
select essai.egal((select count(*)::int from public.visites where session = 'sessionsecurite1'), 1, '… et sa visite se note');

select essai.titre('2. Les demandes sont limitées par connexion');
update public.debit_reglage set maxi = 3, secondes = 3600 where action in ('verifier_code', 'creer_commande', 'noter_visite');
select set_config('request.headers', '{"cf-connecting-ip":"203.0.113.7","x-forwarded-for":"1.1.1.1, 203.0.113.7"}', false) \gset
set role anon;
select public.verifier_code('RIEN', '[]'::jsonb) \gset a_
select public.verifier_code('RIEN', '[]'::jsonb) \gset a_
select public.verifier_code('RIEN', '[]'::jsonb) \gset a_
select essai.refuse($$select public.verifier_code('RIEN', '[]'::jsonb)$$, 'la quatrième demande, pour une limite de trois');
select essai.refuse($$select public.verifier_code('RIEN', '[]'::jsonb)$$, 'la cinquième aussi');
select set_config('request.headers', '{"cf-connecting-ip":"203.0.113.7","x-forwarded-for":"9.9.9.9"}', false) \gset
select essai.refuse($$select public.verifier_code('RIEN', '[]'::jsonb)$$, 'la même connexion, qui se dit venue d''ailleurs');
select set_config('request.headers', '{"cf-connecting-ip":"198.51.100.20"}', false) \gset
select public.verifier_code('RIEN', '[]'::jsonb) \gset b_
reset role;
select essai.verifie(true, 'une autre connexion n''est pas gênée');
select essai.egal((select appels from public.debits where action = 'verifier_code' order by appels desc limit 1), 3,
  'le compteur s''arrête à la limite : un refus n''écrit rien');
select essai.egal((select count(*)::int from public.debits where cle like '%203.0.113%' or cle like '%198.51%'), 0,
  'l''adresse n''est écrite nulle part — seulement son empreinte');

-- Les commandes : la troisième passe, la quatrième non, et rien n'est créé.
select set_config('request.headers', '{"x-forwarded-for":"203.0.113.50, 10.0.0.1"}', false) \gset
set role anon;
select public.creer_commande(jsonb_build_object('nom', 'Sènami', 'tel', '97000001', 'adresse', 'Cadjèhoun'), '[{"produit_id":"prod_sec","quantite":1}]'::jsonb, '', false, false) \gset c1_
select public.creer_commande(jsonb_build_object('nom', 'Sènami', 'tel', '97000001', 'adresse', 'Cadjèhoun'), '[{"produit_id":"prod_sec","quantite":1}]'::jsonb, '', false, false) \gset c2_
select public.creer_commande(jsonb_build_object('nom', 'Sènami', 'tel', '97000001', 'adresse', 'Cadjèhoun'), '[{"produit_id":"prod_sec","quantite":1}]'::jsonb, '', false, false) \gset c3_
reset role;
select count(*)::int as avant from public.commandes \gset
set role anon;
select essai.refuse($$select public.creer_commande(jsonb_build_object('nom', 'Robot', 'tel', '97000002', 'adresse', 'x'), '[{"produit_id":"prod_sec","quantite":1}]'::jsonb, '', false, false)$$,
  'la quatrième commande de la même connexion');
reset role;
select essai.egal((select count(*)::int from public.commandes), :avant, '… et aucune commande n''est créée');

-- La visite en trop : pas d'erreur, rien d'écrit.
set role anon;
select public.noter_visite('visiteurmarteau1', 'sessionmarteau01', 'web', 1, '[]'::jsonb, false, false);
select public.noter_visite('visiteurmarteau1', 'sessionmarteau01', 'web', 1, '[]'::jsonb, false, false);
select public.noter_visite('visiteurmarteau1', 'sessionmarteau01', 'web', 1, '[]'::jsonb, false, false);
select public.noter_visite('visiteurmarteau1', 'sessionmarteau01', 'web', 1, '[]'::jsonb, false, false);
select public.noter_visite('visiteurmarteau1', 'sessionmarteau01', 'web', 1, '[]'::jsonb, false, false);
reset role;
select essai.egal((select ecrans from public.visites where session = 'sessionmarteau01'), 3,
  'trois visites notées sur cinq : les deux en trop sont ignorées, sans erreur');

-- Hors de l'API : la base elle-même, une tâche programmée.
select set_config('request.headers', '', false) \gset
set role anon;
select public.verifier_code('RIEN', '[]'::jsonb) \gset d_
select public.verifier_code('RIEN', '[]'::jsonb) \gset d_
select public.verifier_code('RIEN', '[]'::jsonb) \gset d_
select public.verifier_code('RIEN', '[]'::jsonb) \gset d_
select public.verifier_code('RIEN', '[]'::jsonb) \gset d_
reset role;
select essai.verifie(true, 'hors de l''API, rien n''est limité');

-- Un compte connecté est compté pour lui-même, pas pour sa connexion.
select set_config('request.headers', '{"cf-connecting-ip":"203.0.113.7"}', false) \gset
select essai.devenir(:MODO::uuid); set role authenticated;
select public.verifier_code('RIEN', '[]'::jsonb) \gset e_
reset role; select essai.personne();
select essai.egal((select count(*)::int from public.debits where action = 'verifier_code' and cle = 'c:' || :MODO), 1,
  'un compte connecté a son propre compteur, même depuis une connexion déjà au bout');

select essai.titre('3. La limite atteinte alerte le superadministrateur');
select essai.egal((select count(*)::int from public.alertes_securite where genre = 'debit' and cle like 'verifier_code:%'), 1,
  'une alerte pour les codes de réduction — une seule, malgré les refus répétés');
select essai.egal((select count(*)::int from public.alertes_securite where genre = 'debit' and cle like 'creer_commande:%'), 1,
  'une alerte pour les commandes');
select essai.verifie((select detail from public.alertes_securite where cle like 'creer_commande:%') like '3 demandes « commande » en 60 min depuis une même connexion%',
  'elle dit quoi, combien, en combien de temps');
select essai.egal((select count(*)::int from public.notifications where destinataire = :SUP::uuid and type = 'alerte_securite' and lien = '#/securite'
     and titre = 'Sécurité : limite de demandes atteinte'), 3,
  'le superadministrateur est prévenu de chacune (codes, commandes, visites)');
select essai.egal((select count(*)::int from public.notifications where destinataire = :MODO::uuid and type = 'alerte_securite'), 0,
  'un modérateur ne l''est pas');
select essai.verifie(not public.alerter_securite('debit', (select cle from public.alertes_securite where cle like 'creer_commande:%'), 'x', 'y'),
  'la même alerte ne se répète pas dans l''heure');
set role anon;
select essai.refuse('select count(*) from public.alertes_securite', 'un visiteur lit les alertes');
select essai.refuse('select count(*) from public.debits', 'un visiteur lit les compteurs');
select essai.refuse('select public.alertes_securite_recentes()', 'un visiteur demande les alertes');
select essai.refuse($$select public.alerter_securite('x', 'y', 'Fausse alerte', 'z')$$, 'un visiteur fabrique une alerte');
select essai.refuse($$select public.trop_de_demandes('creer_commande')$$, 'un visiteur appelle le compteur lui-même');
reset role;
select essai.devenir(:MODO::uuid); set role authenticated;
select essai.refuse('select public.alertes_securite_recentes()', 'un modérateur demande les alertes');
select essai.refuse('update public.debit_reglage set maxi = 999999', 'un modérateur relève les limites');
reset role;
select essai.devenir(:SUP::uuid); set role authenticated;
select public.alertes_securite_recentes() as liste \gset
reset role; select essai.personne();
select essai.egal(jsonb_array_length(:'liste'::jsonb), 3, 'le superadministrateur relit les trois alertes');
select essai.verifie(:'liste' not like '%203.0.113%', '… sans aucune adresse');

select essai.titre('4. Un nouveau superadministrateur alerte les autres');
select set_config('bizzoo.compte', 'oui', false) \gset
select essai.devenir(:SUP::uuid);
update public.profils set role = 'superadministrateur', boutique_id = null where id = :MODO::uuid;
select essai.personne();
select essai.verifie((select detail from public.alertes_securite where genre = 'superadmin' and cle = :MODO)
  like 'modo.securite@essai.bj est maintenant superadministrateur. Décidé par : sup.securite@essai.bj.%',
  'l''alerte nomme le nouveau et celui qui l''a décidé');
select essai.verifie(exists (select 1 from public.notifications where destinataire = :SUP::uuid and titre = 'Sécurité : nouveau superadministrateur'),
  'le superadministrateur en place est prévenu');
update public.profils set role = 'moderateur', boutique_id = 'bou_sec' where id = :MODO::uuid;
update public.profils set actif = true where id = :MODO::uuid;
select set_config('bizzoo.compte', '', false) \gset
select essai.egal((select count(*)::int from public.alertes_securite where genre = 'superadmin'), 1,
  'retirer le rôle, ou toucher autre chose, n''alerte pas');

select essai.titre('5. Un code de connexion raté cinq fois alerte');
insert into public.codes_connexion (session_id, utilisateur, tel, code_hache, expire_le)
values (:SES::uuid, :MODO::uuid, '22997000003', repeat('a', 64), now() + interval '10 minutes');
select essai.devenir(:MODO::uuid, :SES::uuid); set role authenticated;
select public.confirmer_code_connexion('111111') \gset f_
select public.confirmer_code_connexion('111112') \gset f_
select public.confirmer_code_connexion('111113') \gset f_
select public.confirmer_code_connexion('111114') \gset f_
reset role;
select essai.egal((select count(*)::int from public.alertes_securite where genre = 'code_faux'), 0, 'quatre codes faux : pas encore');
set role authenticated;
select public.confirmer_code_connexion('111115') as cinq \gset
reset role; select essai.personne();
select essai.egal(:'cinq'::jsonb ->> 'raison', 'code_faux', 'le cinquième est refusé comme les autres');
select essai.verifie((select detail from public.alertes_securite where genre = 'code_faux' and cle = :MODO) like 'Le mot de passe du compte modo.securite@essai.bj a été donné correctement%',
  'le superadministrateur apprend quel compte est visé');

select essai.titre('Le ménage');
update public.debits set fenetre = now() - interval '2 days' where action = 'noter_visite';
select public.menage_securite();
select essai.egal((select count(*)::int from public.debits where action = 'noter_visite'), 0, 'les compteurs de l''avant-veille sont retirés');
select essai.verifie((select count(*) from public.alertes_securite) >= 5, 'les alertes se gardent');
-- On rend les réglages d'origine aux essais suivants.
update public.debit_reglage set maxi = 60, secondes = 600 where action in ('verifier_code', 'creer_commande');
update public.debit_reglage set maxi = 1500, secondes = 300 where action = 'noter_visite';
delete from public.debits;
