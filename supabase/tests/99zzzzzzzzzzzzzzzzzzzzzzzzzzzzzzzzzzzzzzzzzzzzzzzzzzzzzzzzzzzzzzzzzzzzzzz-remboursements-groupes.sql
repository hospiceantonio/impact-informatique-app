-- =========================================================
-- Rembourser plusieurs clients d'un coup (4.18.3)
-- =========================================================
\set ON_ERROR_STOP on
\set QUIET on
\pset tuples_only on
\pset format unaligned
set client_min_messages = notice;
\set S '''11111111-1111-1111-1111-111111111111'''
\set C '''f4183000-0000-0000-0000-0000000000c3'''
select essai.titre('Le remboursement groupé');
insert into auth.users (id, email) values (:C::uuid,'cr@x.bj') on conflict do nothing;
insert into public.clients (id, nom, tel) values (:C::uuid,'Cc','97418301') on conflict do nothing;
insert into public.boutiques (id, nom, devise, actif) values ('bou_rb','Remb','FCFA',true);
insert into public.produits (id, boutique_id, nom, prix, stock, disponible) values ('rb_t','bou_rb','Ticket B',3000,9,true);
create function pg_temp.vendue(n int) returns text language plpgsql as $$
declare r text; begin
  perform essai.devenir('f4183000-0000-0000-0000-0000000000c3'::uuid); set local role authenticated;
  r := public.creer_commande(jsonb_build_object('nom','X','tel','97418301','adresse','Y'),
      jsonb_build_array(jsonb_build_object('produit_id','rb_t','quantite',n)),'',true,true,'{"latitude":6.37,"longitude":2.42}'::jsonb) ->> 'id';
  reset role; perform essai.personne();
  perform public.marquer_payee(r, 'trx_'||r, (select coalesce(acompte,total) from public.commandes where id=r), 'feexpay');
  return r; end $$;
select pg_temp.vendue(1) as a \gset
select pg_temp.vendue(2) as b \gset
select pg_temp.vendue(1) as c \gset
select pg_temp.vendue(1) as d \gset
update public.produits set stock = 0, disponible = false where id = 'rb_t';
select public.remb_lot_creer('Essai', (select jsonb_agg(jsonb_build_object('numero', numero, 'reseau', 'mtn', 'telephone', '0197000001'))
  from public.commandes where id in (:'a',:'b',:'c',:'d'))) as lot \gset
select id as ea from public.remb_envois where commande_id = :'a' \gset
select id as eb from public.remb_envois where commande_id = :'b' \gset
select id as ec from public.remb_envois where commande_id = :'c' \gset
select id as ed from public.remb_envois where commande_id = :'d' \gset
select essai.egal((select montant from public.remb_envois where id = :'eb'), (select verse::bigint from public.commandes where id = :'b'), 'le montant est ce qui a été versé');
select essai.refuse(format($$select public.remb_lot_creer('Encore', '[{"numero":"%s","reseau":"mtn","telephone":"0197000001"}]')$$, (select numero from public.commandes where id=:'a')), 'une commande n''entre pas dans deux lots');
-- les droits
select essai.devenir(:C::uuid); set role authenticated;
select essai.refuse(format('select public.remb_preparer(%L)', :'ea'), 'un client ne lance rien');
select essai.refuse(format('select public.remb_trancher(%L, true, ''REF123'')', :'ea'), 'ni ne tranche');
select essai.refuse(format('select public.remb_exclure(%L, true)', :'ea'), 'ni n''écarte personne');
select essai.refuse(format('select public.remb_resultat(%L, ''paye'')', :'ea'), 'ni ne se déclare remboursé');
select essai.refuse('select * from public.remb_envois', 'ni ne lit la table');
select essai.egal(public.remb_lots_liste()::text, '[]', 'ni ne voit les lots');
reset role;
set role anon; select essai.refuse('select public.remb_lots_liste()', 'un visiteur non plus'); reset role;
-- l'essai d'abord
select essai.devenir(:S::uuid); set role authenticated;
select essai.egal(jsonb_array_length(public.remb_lots_liste() -> 0 -> 'lignes'), 4, 'le superadministrateur voit les quatre');
select essai.egal(public.remb_preparer(:'ea') ->> 'telephone', '0197000001', 'l''essai part');
select essai.refuse(format('select public.remb_preparer(%L)', :'ea'), 'deux clics : un seul envoi');
select essai.refuse(format('select public.remb_preparer(%L)', :'eb'), 'l''essai n''est pas confirmé : le second attend');
select essai.refuse(format('select public.remb_trancher(%L, false, ''rien vu'')', :'ea'), 'un envoi en cours ne se tranche pas');
reset role; select essai.personne();
select essai.egal(public.remb_resultat(:'ea','paye'), 'envoi', '« payé » sans être passé par « envoyé » : refusé');
select essai.egal(public.remb_resultat(:'ea','envoye','PAY1'), 'envoye', 'FeexPay l''a pris');
select essai.egal(jsonb_array_length(public.remb_a_verifier()), 1, 'il se revérifiera');
select essai.egal(public.remb_resultat(:'ea','paye'), 'paye', 'FeexPay confirme');
select essai.egal((select etat from public.commandes where id=:'a'), 'annulee', 'la commande est annulée : personne ne la livre');
select essai.egal((select stock from public.produits where id='rb_t'), 0, 'aucune pièce fantôme ne revient en vente');
select essai.egal((select reference || montant from public.rh_remboursements where commande_id=:'a'), 'PAY1' || (select verse::bigint from public.commandes where id=:'a'), 'le remboursement est noté, avec sa référence');
select essai.egal(public.rh_rembourse_du(:'a') - (select sum(montant) from public.rh_remboursements where commande_id=:'a'), 0::numeric, 'plus rien n''est dû');
select essai.egal((select count(*)::int from public.notifications where commande_id=:'a' and titre='Vous êtes remboursé'), 1, 'le client le sait');
select essai.egal(public.remb_resultat(:'ea','paye'), 'paye', 'la confirmation revient');
select essai.egal((select count(*)::int from public.rh_remboursements where commande_id=:'a'), 1, 'et ne s''écrit pas deux fois');
-- la suite, et les accidents
select essai.devenir(:S::uuid); set role authenticated;
select public.remb_preparer(:'eb') \g /dev/null
select essai.egal(public.remb_preparer(:'ec') ->> 'reseau', 'mtn', 'essai confirmé : les autres partent');
reset role;
select public.remb_resultat(:'eb','incertain','','délai') \g /dev/null
select public.remb_resultat(:'ec','echoue','','refus') \g /dev/null
set role authenticated;
select essai.refuse(format('select public.remb_preparer(%L)', :'eb'), 'incertain : ne repart pas tout seul');
select essai.egal(public.remb_preparer(:'ec') ->> 'id', :'ec', 'refusé par FeexPay : se réessaie');
select public.remb_trancher(:'eb', true, 'VU-CHEZ-FEEX') \g /dev/null
select public.remb_exclure(:'ed', true) \g /dev/null
select essai.refuse(format('select public.remb_preparer(%L)', :'ed'), 'mis de côté : ne part pas');
select public.remb_exclure(:'ed', false) \g /dev/null
reset role; select essai.personne();
select essai.egal((select reference from public.rh_remboursements where commande_id=:'b'), 'VU-CHEZ-FEEX', 'tranché « rendu » : noté');
insert into public.rh_remboursements (commande_id, montant, mode, reference) values (:'d', 100, 'mobile_money', 'MAIN');
select essai.devenir(:S::uuid); set role authenticated;
select essai.refuse(format('select public.remb_preparer(%L)', :'ed'), 'déjà rendu à la main ailleurs : ne part pas');
select essai.refuse(format('select public.remb_trancher(%L, true, ''ENCORE'')', :'ed'), 'ni ne se note deux fois');
reset role; select essai.personne();
