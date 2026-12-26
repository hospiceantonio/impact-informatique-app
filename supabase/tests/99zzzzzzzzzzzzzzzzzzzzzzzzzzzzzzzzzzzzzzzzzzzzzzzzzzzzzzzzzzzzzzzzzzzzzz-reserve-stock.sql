-- =========================================================
-- Une commande réserve ses pièces, le temps de payer (4.18.1)
-- =========================================================
\set ON_ERROR_STOP on
\set QUIET on
\pset tuples_only on
\pset format unaligned
set client_min_messages = notice;
\set A '''f4181000-0000-0000-0000-0000000000a1'''
\set B '''f4181000-0000-0000-0000-0000000000b2'''
\set C '''f4181000-0000-0000-0000-0000000000c3'''
select essai.titre('La réserve du stock');
insert into auth.users (id, email) values (:A::uuid,'ra@x.bj'),(:B::uuid,'rb@x.bj'),(:C::uuid,'rc@x.bj') on conflict do nothing;
insert into public.clients (id, nom, tel) values (:A::uuid,'Aa','97418101'),(:B::uuid,'Bb','97418102'),(:C::uuid,'Cc','97418103') on conflict do nothing;
insert into public.boutiques (id, nom, devise, actif) values ('bou_res','Réserve','FCFA',true);
insert into public.produits (id, boutique_id, nom, prix, stock, disponible) values ('res_t','bou_res','Ticket R',3000,3,true);
create function pg_temp.commande(qui uuid, tel text, n int) returns text language plpgsql as $$
declare r text; begin
  perform essai.devenir(qui); set local role authenticated;
  begin r := public.creer_commande(jsonb_build_object('nom','X','tel',tel,'adresse','Y'),
      jsonb_build_array(jsonb_build_object('produit_id','res_t','quantite',n)),'',true,true,'{"latitude":6.37,"longitude":2.42}'::jsonb) ->> 'id';
  exception when others then r := 'REFUS ' || sqlerrm; end;
  reset role; perform essai.personne(); return r; end $$;
select pg_temp.commande(:A::uuid,'97418101',2) as a \gset
select essai.egal(left(:'a', 4), 'cmd_', 'A prend 2 tickets sur 3');
select essai.egal(pg_temp.commande(:B::uuid,'97418102',2) like 'REFUS%en train de payer%', true, 'B en veut 2 : refusé, il n''en reste qu''un de libre');
select essai.egal(pg_temp.commande(:B::uuid,'97418102',4) like 'REFUS Plus que 3%', true, 'plus que le stock : le message d''avant');
select pg_temp.commande(:B::uuid,'97418102',1) as b \gset
select essai.egal(:'b' like 'cmd_%', true, 'B prend le dernier');
select essai.egal(pg_temp.commande(:C::uuid,'97418103',1) like 'REFUS%', true, 'C : plus rien de libre');
select pg_temp.commande(:A::uuid,'97418101',2) as a2 \gset
select essai.egal(:'a2' like 'cmd_%', true, 'A recommence son panier : le sien d''avant ne le bloque pas');
select essai.egal(jsonb_array_length(public.reserver_commande(:'a')), 1, 'mais l''ancien ne se paie plus');
select essai.egal(public.manquants_de_commande(:'a') -> 0 ->> 'reserve', 'true', 'et on sait dire pourquoi');
select essai.egal(public.reserver_commande(:'a2')::text, '[]', 'le nouveau, si');
begin; select set_config('bizzoo.interne', 'oui', true) as oui \gset
update public.commandes set reserve_jusqua = now() - interval '1 second' where id = :'b';
commit;
select pg_temp.commande(:C::uuid,'97418103',1) as c \gset
select essai.egal(:'c' like 'cmd_%', true, 'dix minutes sans payer : la pièce de B revient à C');
select essai.egal(jsonb_array_length(public.reserver_commande(:'b')), 1, 'B, revenu trop tard, ne peut plus payer');
select public.marquer_payee(x, 'trx_'||x, (select coalesce(acompte,total) from public.commandes where id=x), 'feexpay') from unnest(array[:'a2',:'c']) x \g /dev/null
select essai.egal((select stock from public.produits where id='res_t'), 0, 'payées : stock à zéro, trois vendus, pas un de plus');
-- (4.18.2) la demande partie sur le téléphone
select essai.egal(pg_temp.commande(:B::uuid,'97418102',1) like 'REFUS%', true, 'stock à zéro : aucune commande');
select essai.egal(jsonb_array_length(public.reserver_commande(:'b')), 1, 'stock à zéro : aucun paiement ne part');
update public.produits set stock = 1 where id='res_t';
select pg_temp.commande(:A::uuid,'97418101',1) as d \gset
select essai.egal(public.noter_reference(:'d','REFD1','feexpay','MTN')::text, 'true', 'la demande part');
select essai.egal((select reserve_jusqua > now() + interval '29 minutes' from public.commandes where id=:'d'), true, 'sa pièce est gardée 30 minutes');
select essai.egal(pg_temp.commande(:A::uuid,'97418101',1) like 'REFUS%', true, 'même lui ne la reprend pas tant qu''il peut encore valider');
select essai.egal(public.liberer_commande(:'d','AUTRE'), false, 'l''échec d''une autre demande ne libère rien');
select essai.egal(public.liberer_commande(:'d','REFD1'), true, 'échec confirmé : la pièce repart');
select essai.egal(pg_temp.commande(:B::uuid,'97418102',1) like 'cmd_%', true, 'et B la prend aussitôt');
update public.produits set sur_commande = true where id='res_t';
select essai.egal(pg_temp.commande(:B::uuid,'97418102',5) like 'cmd_%', true, '« sur commande » : aucun plafond, comme avant');
set role authenticated;
select essai.refuse($$select public.reserver_commande('x')$$, 'personne ne réserve à la main');
select essai.refuse($$select public.liberer_commande('x','y')$$, 'ni ne libère');
reset role;
