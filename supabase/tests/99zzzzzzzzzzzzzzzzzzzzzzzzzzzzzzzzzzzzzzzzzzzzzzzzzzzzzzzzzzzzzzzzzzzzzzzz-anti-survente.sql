-- =========================================================
-- Limite par client et arrêt automatique (4.19.0)
-- =========================================================
\set ON_ERROR_STOP on
\set QUIET on
\pset tuples_only on
\pset format unaligned
set client_min_messages = notice;
\set A '''f4190000-0000-0000-0000-0000000000a1'''
\set B '''f4190000-0000-0000-0000-0000000000b2'''
select essai.titre('Limite par client et arrêt automatique');
insert into auth.users (id, email) values (:A::uuid,'la@x.bj'),(:B::uuid,'lb@x.bj') on conflict do nothing;
insert into public.clients (id, nom, tel) values (:A::uuid,'Aa','97419001'),(:B::uuid,'Bb','97419002') on conflict do nothing;
insert into public.boutiques (id, nom, devise, actif) values ('bou_lim','Limite','FCFA',true);
insert into public.produits (id, boutique_id, nom, prix, stock, disponible) values ('lim_t','bou_lim','Ticket L',3000,20,true);
create function pg_temp.commande(qui uuid, tel text, n int) returns text language plpgsql as $$
declare r text; begin
  perform essai.devenir(qui); set local role authenticated;
  begin r := public.creer_commande(jsonb_build_object('nom','X','tel',tel,'adresse','Y'),
      jsonb_build_array(jsonb_build_object('produit_id','lim_t','quantite',n)),'',true,true,'{"latitude":6.37,"longitude":2.42}'::jsonb) ->> 'id';
  exception when others then r := 'REFUS ' || sqlerrm; end;
  reset role; perform essai.personne(); return r; end $$;
create function pg_temp.payer(x text) returns void language sql as $$
  select public.marquer_payee(x, 'trx_'||x, (select coalesce(acompte,total) from public.commandes where id=x), 'feexpay') $$;
-- Un achat d'avant la limite ne compte pas.
select pg_temp.commande(:A::uuid,'97419001',5) as a0 \gset
select pg_temp.payer(:'a0') \g /dev/null
select essai.egal(:'a0' like 'cmd_%', true, 'sans limite : 5 pièces, comme avant');
select essai.refuse($$update public.produits set max_client = 0 where id='lim_t'$$, 'une limite de zéro n''existe pas');
select pg_sleep(0.05) \g /dev/null
update public.produits set max_client = 2, max_client_depuis = '2000-01-01' where id='lim_t';
select essai.egal((select max_client_depuis > now() - interval '1 minute' from public.produits where id='lim_t'), true, 'la date se pose toute seule');
select essai.egal(pg_temp.commande(:A::uuid,'97419001',3) like 'REFUS%limité à 2 par client. Réduisez%', true, '3 demandées, 2 au plus : refusé, et dit');
select pg_temp.commande(:A::uuid,'97419001',2) as a1 \gset
select essai.egal(:'a1' like 'cmd_%', true, '2 : accepté (l''achat d''avant la limite ne compte pas)');
select essai.egal(jsonb_array_length(public.reserver_paiement(:'a1')), 0, 'et elle se paie');
select pg_temp.payer(:'a1') \g /dev/null
select essai.egal(pg_temp.commande(:A::uuid,'97419001',1) like 'REFUS%déjà commandé 2.%', true, 'une de plus : refusé, 2 déjà payées');
select essai.egal(pg_temp.commande(:B::uuid,'2290197419001',1) like 'REFUS%déjà commandé 2.%', true, 'un autre compte, le même téléphone : refusé');
select essai.egal(pg_temp.commande(:A::uuid,'97419009',1) like 'REFUS%', true, 'le même compte, un autre téléphone : refusé');
-- Deux commandes en attente : la seconde naît quand la réserve de la première est finie.
select pg_temp.commande(:B::uuid,'97419002',2) as b1 \gset
begin; select set_config('bizzoo.interne', 'oui', true) as oui \gset
update public.commandes set reserve_jusqua = now() - interval '1 second' where id = :'b1';
commit;
select pg_temp.commande(:B::uuid,'97419002',2) as b2 \gset
select essai.egal(:'b2' like 'cmd_%', true, 'B recommence son panier : accepté');
select essai.egal((public.reserver_paiement(:'b1') -> 0 ->> 'limite')::int, 2, 'l''ancienne ne se paie plus : la limite est dite');
select essai.egal(jsonb_array_length(public.reserver_paiement(:'b2')), 0, 'la nouvelle, si');
select public.noter_reference(:'b2','REFL1','feexpay','MTN') \g /dev/null
select essai.egal(pg_temp.commande(:B::uuid,'97419002',1) like 'REFUS%', true, 'demande de paiement en cours : pas une de plus');
select pg_temp.payer(:'b2') \g /dev/null
begin; select set_config('bizzoo.interne', 'oui', true) as oui \gset
update public.commandes set etat = 'annulee' where id = :'b2';
commit;
select essai.egal(pg_temp.commande(:B::uuid,'97419002',2) like 'cmd_%', true, 'commande annulée : elle ne compte plus');
update public.produits set max_client = null where id='lim_t';
select essai.egal((select max_client_depuis is null from public.produits where id='lim_t'), true, 'limite retirée');
select essai.egal(pg_temp.commande(:A::uuid,'97419001',3) like 'cmd_%', true, 'et l''on commande comme avant');

-- ---------- L'arrêt automatique ----------
insert into public.produits (id, boutique_id, nom, prix, stock, disponible) values ('cut_t','bou_lim','Ticket C',3000,2,true);
create function pg_temp.brute(n int) returns text language plpgsql as $$
declare i text := 'cmd_cut' || replace(gen_random_uuid()::text,'-',''); begin
  perform set_config('bizzoo.interne','oui',true);
  insert into public.commandes (id, client_nom, client_tel) values (i,'Z','97419050');
  insert into public.commande_lignes (id, commande_id, produit_id, quantite) values ('lig_'||i, i, 'cut_t', n);
  perform set_config('bizzoo.interne','',true); return i; end $$;
select pg_temp.brute(2) as c1 \gset
select pg_temp.brute(1) as c2 \gset
select pg_temp.brute(1) as c3 \gset
select pg_temp.payer(:'c1') \g /dev/null
select essai.egal((select en_pause or survente_le is not null from public.produits where id='cut_t'), false, 'dernière pièce vendue : une rupture, pas une survente');
select pg_temp.payer(:'c2') \g /dev/null
select essai.egal((select etat from public.commandes where id=:'c2'), 'payee', 'payée en trop : le paiement s''écrit quand même');
select essai.egal((select en_pause and survente_le is not null from public.produits where id='cut_t'), true, 'et la vente s''arrête toute seule');
select essai.egal((select count(*) > 0 and bool_and(lien = '#/produit/cut_t' and sonne) from public.notifications where titre = 'Vente arrêtée : Ticket C'), true, 'l''équipe est prévenue, avec le lien du produit');
select count(*) as n1 from public.notifications where titre = 'Vente arrêtée : Ticket C' \gset
update public.produits set stock = 10, disponible = true where id='cut_t';
select essai.egal((select survente_le is not null from public.produits where id='cut_t'), true, 'stock corrigé : la vente reste arrêtée');
select essai.egal(public.reserver_paiement(:'c3') -> 0 ->> 'reserve', 'false', 'une commande en attente ne se paie plus');
update public.produits set stock = 0 where id='cut_t';
select pg_temp.payer(:'c3') \g /dev/null
select essai.egal((select count(*) from public.notifications where titre = 'Vente arrêtée : Ticket C')::int, :n1, 'un second paiement en trop : pas de seconde alerte');
update public.produits set stock = 5, disponible = true, en_pause = false where id='cut_t';
select essai.egal((select survente_le is null from public.produits where id='cut_t'), true, 'remis en vente : l''arrêt est levé');
select pg_temp.brute(1) as c4 \gset
select essai.egal(public.reserver_paiement(:'c4')::text, '[]', 'et l''on peut payer de nouveau');
update public.produits set en_pause = true, survente_le = now() where id='cut_t';
select essai.egal((select survente_le is null from public.produits where id='cut_t'), true, 'personne n''écrit l''arrêt à la main');
update public.produits set en_pause = false, sur_commande = true, stock = 0 where id='cut_t';
select pg_temp.brute(4) as c5 \gset
select pg_temp.payer(:'c5') \g /dev/null
select essai.egal((select en_pause from public.produits where id='cut_t'), false, '« sur commande » : rien à arrêter');
set role authenticated;
select essai.refuse($$select public.limites_depassees('x')$$, 'personne ne lit les limites d''un autre');
reset role;
