-- =========================================================
-- Le suivi des livreurs tient application fermée (4.11.0)
--
-- Ce qu'on prouve :
--   1. le jeton de suivi vaut trente jours, et se prolonge tant que le
--      téléphone s'en sert ; il s'efface quand le livreur n'est plus
--      disponible ;
--   2. le livreur déclare l'état de son téléphone ; ce qui n'est pas
--      attendu est ignoré, rien n'est cru tel quel ; un autre que lui ne
--      le déclare pas à sa place ;
--   3. qui voit sa position voit son téléphone — pas un visiteur, pas un
--      autre livreur ;
--   4. le réveil : un livreur disponible dont la position se tait est
--      réveillé, une fois toutes les 8 minutes ; pas celui qui vient de
--      donner sa position, ni celui qui n'est plus disponible, ni celui
--      sans téléphone enregistré ; muet depuis six heures, une fois par
--      heure ; seul le serveur le demande.
-- =========================================================

\set ON_ERROR_STOP on
\set QUIET on
\pset tuples_only on
\pset format unaligned
set client_min_messages = notice;

\set SUP  '''11111111-1111-1111-1111-111111111111'''
\set LA   '''5f5f5f00-0000-0000-0000-00000000000a'''
\set LB   '''5f5f5f00-0000-0000-0000-00000000000b'''
\set LC   '''5f5f5f00-0000-0000-0000-00000000000c'''

select essai.titre('Le décor : trois livreurs de BIZZOO, disponibles, position validée');
insert into auth.users (id, email) values (:LA::uuid, 'la.suivi@essai.bj'), (:LB::uuid, 'lb.suivi@essai.bj'), (:LC::uuid, 'lc.suivi@essai.bj')
on conflict do nothing;
select set_config('bizzoo.compte', 'oui', false) \gset
update public.profils set role = 'livreur', actif = true, boutique_id = null, disponible = true, courses_bloquees = false,
       nom = case id when :LA::uuid then 'Afi' when :LB::uuid then 'Boni' else 'Codjo' end
 where id in (:LA::uuid, :LB::uuid, :LC::uuid);
select set_config('bizzoo.compte', '', false) \gset
insert into public.positions_livreurs (profil_id, latitude, longitude, adresse, enregistre_le)
select x, 6.37, 2.42, 'Cotonou', now() from unnest(array[:LA::uuid, :LB::uuid, :LC::uuid]) x
on conflict (profil_id) do update set enregistre_le = now();
delete from public.suivis_livreurs where profil_id in (:LA::uuid, :LB::uuid, :LC::uuid);
delete from public.appareils_push where compte in (:LA::uuid, :LB::uuid, :LC::uuid);
delete from public.telephones_livreurs;
-- Les autres suivis de la base d'essai ne doivent pas se mêler du réveil.
update public.suivis_livreurs set reveille_le = now();

select essai.titre('1. Le jeton de suivi : trente jours');
select essai.devenir(:LA::uuid); set role authenticated;
select public.ouvrir_suivi_livreur() as ouvert \gset
reset role; select essai.personne();
select (:'ouvert'::jsonb ->> 'jeton') as jeton_a \gset
select essai.verifie((:'ouvert'::jsonb ->> 'expire_le')::timestamptz > now() + interval '29 days', 'la base annonce trente jours');
select essai.verifie((select expire_le > now() + interval '29 days' from public.suivis_livreurs where profil_id = :LA::uuid),
  '… et les garde');
update public.suivis_livreurs set expire_le = now() + interval '2 days' where profil_id = :LA::uuid;
update public.positions_livreurs set enregistre_le = now() - interval '5 minutes' where profil_id = :LA::uuid;
set role anon;
select public.position_livreur(:'jeton_a', 6.371, 2.421, 20, true, 5) as r \gset
reset role;
select essai.egal(:'r'::jsonb ->> 'continuer', 'true', 'le téléphone, application fermée, envoie sa position');
select essai.verifie((select expire_le > now() + interval '29 days' from public.suivis_livreurs where profil_id = :LA::uuid),
  'chaque position reçue redonne trente jours au jeton');
select essai.verifie((select enregistre_le > now() - interval '10 seconds' from public.positions_livreurs where profil_id = :LA::uuid),
  '… et la position est à jour');

select essai.titre('2. Le livreur déclare l''état de son téléphone');
select essai.devenir(:LA::uuid); set role authenticated;
select public.declarer_etat_telephone('{"plateforme":"android","application":"4.11.0","code":144,"ecrans":144,"android":34,
  "marque":"TECNO","modele":"TECNO KI5k","notifications":true,"position":"utilisation","batterie":false,
  "localisation":true,"suivi":true,"push":true}'::jsonb) as fait \gset
reset role; select essai.personne();
select essai.egal(:'fait'::text, 't', 'accepté');
select essai.egal((select etat ->> 'application' from public.telephones_livreurs where profil_id = :LA::uuid), '4.11.0', 'la version de l''application');
select essai.egal((select (etat ->> 'position') || '/' || (etat ->> 'batterie') || '/' || (etat ->> 'notifications')
                     from public.telephones_livreurs where profil_id = :LA::uuid), 'utilisation/false/true',
  'la position pas sur « toujours », la batterie limitée, les notifications permises');
select essai.devenir(:LA::uuid); set role authenticated;
select public.declarer_etat_telephone('{"plateforme":"minitel","application":"<script>alert(1)</script>","code":"1; drop table profils",
  "marque":"<b>X</b>","position":"partout","batterie":"oui","role":"superadministrateur","secret":"x","notifications":false}'::jsonb) as fait2 \gset
reset role; select essai.personne();
select etat as e from public.telephones_livreurs where profil_id = :LA::uuid \gset
select essai.egal(:'e'::jsonb ->> 'plateforme', 'web', 'une plateforme inconnue : « web »');
select essai.egal(:'e'::jsonb ->> 'application', 'scriptalert1script', 'une version piégée : ses lettres seulement');
select essai.verifie(not (:'e'::jsonb ? 'code') and not (:'e'::jsonb ? 'position') and not (:'e'::jsonb ? 'batterie'),
  'un nombre, un choix ou un oui/non mal formé : ignoré');
select essai.verifie(not (:'e'::jsonb ? 'role') and not (:'e'::jsonb ? 'secret'), 'ce qui n''est pas attendu ne s''écrit pas');
select essai.egal(:'e'::jsonb ->> 'marque', 'bXb', 'une marque piégée : nettoyée');
select essai.egal((select count(*)::int from public.profils where id = :LA::uuid and role = 'livreur'), 1, '… et le compte n''a pas bougé');
-- Qui n'est pas livreur ne déclare rien ; un visiteur non plus.
select essai.devenir(:SUP::uuid); set role authenticated;
select public.declarer_etat_telephone('{"plateforme":"android"}'::jsonb) as sup \gset
reset role; select essai.personne();
select essai.egal(:'sup'::text, 'f', 'le superadministrateur n''est pas un livreur : rien');
set role anon;
select essai.refuse($$select public.declarer_etat_telephone('{"plateforme":"android"}'::jsonb)$$, 'un visiteur déclare un téléphone');
select essai.refuse('select count(*) from public.telephones_livreurs', 'un visiteur lit les téléphones');
reset role;
select essai.devenir(:LB::uuid); set role authenticated;
select essai.refuse($$insert into public.telephones_livreurs (profil_id, etat) values ('5f5f5f00-0000-0000-0000-00000000000b', '{}')$$,
  'un livreur écrit la table sans passer par la fonction');
select public.declarer_etat_telephone('{"plateforme":"web"}'::jsonb);
reset role; select essai.personne();

select essai.titre('3. Qui voit sa position voit son téléphone');
select essai.devenir(:LB::uuid); set role authenticated;
select essai.egal((select count(*)::int from public.telephones_livreurs), 1, 'un livreur ne lit que le sien');
select essai.egal((select etat ->> 'plateforme' from public.telephones_livreurs), 'web', '… celui qu''il a déclaré (il utilise le site)');
reset role; select essai.personne();
select essai.devenir(:SUP::uuid); set role authenticated;
select essai.egal((select count(*)::int from public.telephones_livreurs where profil_id in (:LA::uuid, :LB::uuid)), 2,
  'le superadministrateur lit ceux de tous');
select essai.refuse($$update public.telephones_livreurs set etat = '{}'$$, 'le superadministrateur réécrit l''état d''un téléphone');
reset role; select essai.personne();

select essai.titre('4. Le serveur réveille le suivi qui se tait');
-- Afi : suivie, téléphone enregistré, position d'il y a 20 minutes.
insert into public.appareils_push (jeton, compte, application) values
  ('jeton-push-afi-aaaaaaaaaaaaaaaaaaaa', :LA::uuid, 'admin'),
  ('jeton-push-afi-client-aaaaaaaaaaaaa', :LA::uuid, 'client');
update public.positions_livreurs set enregistre_le = now() - interval '20 minutes' where profil_id = :LA::uuid;
-- Boni : suivi, téléphone enregistré, position toute fraîche.
select essai.devenir(:LB::uuid); set role authenticated;
select public.ouvrir_suivi_livreur() ->> 'jeton' as jeton_b \gset
reset role; select essai.personne();
insert into public.appareils_push (jeton, compte, application) values ('jeton-push-boni-bbbbbbbbbbbbbbbbbbb', :LB::uuid, 'admin');
update public.positions_livreurs set enregistre_le = now() where profil_id = :LB::uuid;
-- Codjo : suivi, position ancienne, mais aucun téléphone enregistré.
select essai.devenir(:LC::uuid); set role authenticated;
select public.ouvrir_suivi_livreur() ->> 'jeton' as jeton_c \gset
reset role; select essai.personne();
update public.positions_livreurs set enregistre_le = now() - interval '20 minutes' where profil_id = :LC::uuid;

set role authenticated;
select essai.refuse('select public.suivis_a_reveiller()', 'un compte demande qui réveiller');
select essai.refuse('select public.reveiller_suivis()', 'un compte lance le réveil');
reset role;
set role anon;
select essai.refuse('select public.suivis_a_reveiller()', 'un visiteur demande qui réveiller');
reset role;

select public.suivis_a_reveiller() as r1 \gset
select essai.egal(:'r1'::text, '["jeton-push-afi-aaaaaaaaaaaaaaaaaaaa"]',
  'Afi seule : son téléphone de BIZZOO Admin (pas celui de l''application cliente, ni Boni, ni Codjo)');
select public.suivis_a_reveiller() as r2 \gset
select essai.egal(:'r2'::text, '[]', 'redemandé aussitôt : personne — pas deux réveils en 8 minutes');
update public.suivis_livreurs set reveille_le = now() - interval '9 minutes' where profil_id = :LA::uuid;
select public.suivis_a_reveiller() as r3 \gset
select essai.egal(jsonb_array_length(:'r3'::jsonb), 1, 'neuf minutes plus tard, toujours muette : réveillée de nouveau');
-- Muette depuis six heures : une fois par heure seulement.
update public.positions_livreurs set enregistre_le = now() - interval '7 hours' where profil_id = :LA::uuid;
update public.suivis_livreurs set reveille_le = now() - interval '20 minutes' where profil_id = :LA::uuid;
select public.suivis_a_reveiller() as r4 \gset
select essai.egal(:'r4'::text, '[]', 'muette depuis sept heures, réveillée il y a vingt minutes : on attend l''heure');
update public.suivis_livreurs set reveille_le = now() - interval '61 minutes' where profil_id = :LA::uuid;
select public.suivis_a_reveiller() as r5 \gset
select essai.egal(jsonb_array_length(:'r5'::jsonb), 1, '… une heure passée : réveillée');
-- Elle répond : plus de réveil.
update public.suivis_livreurs set reveille_le = now() - interval '2 hours' where profil_id = :LA::uuid;
update public.positions_livreurs set enregistre_le = now() - interval '5 minutes' where profil_id = :LA::uuid;
set role anon;
select public.position_livreur(:'jeton_a', 6.372, 2.422, 15, true, 3) \gset p_
reset role;
select public.suivis_a_reveiller() as r6 \gset
select essai.egal(:'r6'::text, '[]', 'son téléphone a répondu : plus rien à réveiller');
-- Elle n'est plus disponible : le suivi s'efface, et on ne la réveille pas.
update public.positions_livreurs set enregistre_le = now() - interval '20 minutes' where profil_id = :LA::uuid;
select set_config('bizzoo.compte', 'oui', false) \gset
update public.profils set disponible = false where id = :LA::uuid;
select set_config('bizzoo.compte', '', false) \gset
select public.suivis_a_reveiller() as r7 \gset
select essai.egal(:'r7'::text, '[]', 'plus disponible : on ne réveille pas son téléphone');
set role anon;
select public.position_livreur(:'jeton_a', 6.372, 2.422, 15, true, 3) as fin \gset
reset role;
select essai.egal(:'fin'::jsonb ->> 'continuer', 'false', '… et s''il se manifeste, la base lui dit d''arrêter');
select essai.egal((select count(*)::int from public.suivis_livreurs where profil_id = :LA::uuid), 0, 'son jeton est effacé');
-- L'horloge : sans adresse d'envoi réglée, elle ne fait rien — sans erreur.
select essai.verifie(public.reveiller_suivis() is not null, 'l''horloge tourne sans erreur');

select essai.titre('Le ménage');
delete from public.suivis_livreurs where profil_id in (:LA::uuid, :LB::uuid, :LC::uuid);
delete from public.appareils_push where compte in (:LA::uuid, :LB::uuid, :LC::uuid);
delete from public.telephones_livreurs where profil_id in (:LA::uuid, :LB::uuid, :LC::uuid);
select set_config('bizzoo.compte', 'oui', false) \gset
update public.profils set actif = false where id in (:LA::uuid, :LB::uuid, :LC::uuid);
select set_config('bizzoo.compte', '', false) \gset
