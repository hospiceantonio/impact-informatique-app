-- =========================================================
-- Livraison de colis : BIZZOO porte un colis d'un lieu à un autre (4.13.0)
--
-- Ce qu'on prouve :
--   1. le prix : le tarif au kilomètre des commandes, entre les deux lieux ;
--   2. qui demande : un compte client connecté ; ni un visiteur, ni un
--      compte de l'équipe ; il faut les deux lieux et les deux contacts ;
--   3. la demande est une commande « colis » : une ligne à 0 franc, les
--      frais seuls à payer, en entier ;
--   4. payée, elle est « prête » sans boutique, proposée aux livreurs, et
--      leur fiche dit où récupérer et à qui livrer — pas le payeur ;
--   5. le livreur la prend, part, remet ; le client confirme ; le livreur
--      touche sa part ;
--   6. la boutique de service reste fermée et ne se commande pas ; le
--      genre ne se déclare pas de dehors.
-- =========================================================

\set ON_ERROR_STOP on
\set QUIET on
\pset tuples_only on
\pset format unaligned
set client_min_messages = notice;

\set SUP '''11111111-1111-1111-1111-111111111111'''
\set CLIENT '''ffffffff-2222-2222-2222-222222222222'''
\set L1 '''c0115000-0000-0000-0000-0000000000a1'''
\set L2 '''c0115000-0000-0000-0000-0000000000a2'''

update public.cascade_reglage set actif = false where id = 1;
update public.paiement set livraison_latitude = 6.3654, livraison_longitude = 2.4183 where id = 1;

select essai.titre('Le décor : deux livreurs de BIZZOO');
insert into auth.users (id, email) values (:L1::uuid, 'l1.colis@essai.bj'), (:L2::uuid, 'l2.colis@essai.bj')
on conflict do nothing;
update public.profils p set role = 'livreur', actif = true, boutique_id = null, nom = v.n, tel = v.t
  from (values (:L1::uuid, 'Colas', '0196820001'), (:L2::uuid, 'Colette', '0196820002')) as v(i, n, t)
 where p.id = v.i;
insert into public.positions_livreurs (profil_id, latitude, longitude, adresse)
select i, 6.37, 2.42, 'Cotonou' from unnest(array[:L1::uuid, :L2::uuid]) i
on conflict (profil_id) do nothing;
select essai.egal((select actif::text from public.boutiques where id = 'bou_colis'), 'false', 'la boutique de service existe, fermée');
select essai.egal((select prix::int from public.produits where id = 'prod_colis'), 0, 'sa ligne « Colis à livrer » est à 0 franc');

select essai.titre('1. Le prix : le tarif au kilomètre, entre les deux lieux');
select essai.devenir(:CLIENT::uuid); set role authenticated;
select public.devis_colis(6.3654, 2.4183, 6.3700, 2.4250, 'moto') as pres \gset
select public.devis_colis(6.3654, 2.4183, 6.4969, 2.6289, 'moto') as loin \gset
select public.devis_colis(6.3654, 2.4183, 6.3700, 2.4250, 'tricycle') as tri \gset
select essai.refuse($$select public.devis_colis(6.3654, 2.4183, 6.3654, 2.4183, 'moto')$$, 'le même lieu au départ et à l''arrivée');
select essai.refuse($$select public.devis_colis(null, null, 6.37, 2.42, 'moto')$$, 'sans lieu de récupération');
select essai.refuse($$select public.devis_colis(6.37, 2.42, 0, 0, 'moto')$$, 'sans lieu de livraison');
reset role; select essai.personne();
select essai.egal((:'pres'::jsonb ->> 'frais')::int, (select moto_forfait from public.paiement where id = 1),
  'tout près : le forfait de la moto');
select essai.egal((:'pres'::jsonb ->> 'km_factures')::int, 0, 'aucun kilomètre au-delà du rayon');
select essai.verifie((:'loin'::jsonb ->> 'km_factures')::int > 0, 'loin (Porto-Novo) : des kilomètres au-delà du rayon');
select essai.egal((:'loin'::jsonb ->> 'frais')::int,
  (select moto_forfait + (:'loin'::jsonb ->> 'km_factures')::int * moto_prix_km from public.paiement where id = 1),
  'forfait + kilomètres entamés × prix du kilomètre');
select essai.egal((:'tri'::jsonb ->> 'frais')::int, (select tricycle_forfait from public.paiement where id = 1),
  'en tricycle : le forfait du tricycle');
select essai.refuse($$set local role anon; select public.devis_colis(6.3654, 2.4183, 6.37, 2.425, 'moto')$$, 'un visiteur demande un prix');

select essai.titre('2. Qui demande, et avec quoi');
\set DEM '''{"nom":"Rita","tel":"97666020","indicatif":"229"}'''
\set RET '''{"nom":"Chez Koffi","tel":"01 96 00 00 11","adresse":"Carrefour Agla, maison verte","latitude":6.3654,"longitude":2.4183}'''
\set DES '''{"nom":"Maman Sika","tel":"0196000022","adresse":"Akpakpa, face pharmacie","latitude":6.3700,"longitude":2.4250}'''
select essai.refuse(format($$set local role anon; select public.creer_colis(%L::jsonb, %L::jsonb, %L::jsonb, 'Un carton', 'moto')$$, :DEM, :RET, :DES),
  'un visiteur sans compte');
select essai.devenir(:SUP::uuid); set role authenticated;
select essai.refuse(format($$select public.creer_colis(%L::jsonb, %L::jsonb, %L::jsonb, 'Un carton', 'moto')$$, :DEM, :RET, :DES),
  'un compte de l''équipe');
reset role; select essai.personne();
select essai.devenir(:CLIENT::uuid); set role authenticated;
select essai.refuse(format($$select public.creer_colis(%L::jsonb, %L::jsonb, %L::jsonb, '', 'moto')$$, :DEM,
  '{"nom":"Chez Koffi","tel":"0196000011","adresse":"","latitude":6.3654,"longitude":2.4183}', :DES), 'sans adresse de récupération');
select essai.refuse(format($$select public.creer_colis(%L::jsonb, %L::jsonb, %L::jsonb, '', 'moto')$$, :DEM,
  '{"nom":"Chez Koffi","tel":"","adresse":"Agla","latitude":6.3654,"longitude":2.4183}', :DES), 'sans numéro à la récupération');
select essai.refuse(format($$select public.creer_colis(%L::jsonb, %L::jsonb, %L::jsonb, '', 'moto')$$, :DEM,
  '{"nom":"Chez Koffi","tel":"0196000011","adresse":"Agla"}', :DES), 'sans position de récupération');
select essai.refuse(format($$select public.creer_colis(%L::jsonb, %L::jsonb, %L::jsonb, '', 'moto')$$, :DEM, :RET,
  '{"nom":"","tel":"0196000022","adresse":"Akpakpa","latitude":6.37,"longitude":2.425}'), 'sans nom du destinataire');
select essai.refuse(format($$select public.creer_colis(%L::jsonb, %L::jsonb, %L::jsonb, '', 'moto')$$, :DEM, :RET,
  '{"nom":"Sika","tel":"12","adresse":"Akpakpa","latitude":6.37,"longitude":2.425}'), 'sans numéro du destinataire');
select essai.refuse(format($$select public.creer_colis(%L::jsonb, %L::jsonb, %L::jsonb, '', 'moto')$$, :DEM, :RET,
  '{"nom":"Sika","tel":"0196000022","adresse":"Akpakpa","latitude":"6.37; drop","longitude":2.425}'), 'une position qui n''est pas un nombre');
select essai.refuse(format($$select public.creer_colis(%L::jsonb, %L::jsonb, %L::jsonb, '', 'avion')$$, :DEM, :RET, :DES), 'un véhicule inconnu');
select essai.egal((select count(*)::int from public.commandes where genre_commande = 'colis'), 0, 'aucun refus n''a laissé de demande');

select essai.titre('3. La demande : une commande « colis », les frais seuls à payer');
select public.creer_colis(:DEM::jsonb, :RET::jsonb, :DES::jsonb, 'Un carton de livres, fragile', 'moto') as g \gset
select :'g'::jsonb ->> 'id' as cmd \gset
select public.suivre_commande(:'cmd', '97666020') ->> 'etat' as suivi \gset
select essai.sans_effet(format($$update public.commandes set colis_fiche = '{}'::jsonb where id = %L$$, :'cmd'), 'le client réécrit sa demande après coup');
select essai.refuse($$select public.creer_commande('{"nom":"Rita","tel":"97666020","adresse":"Akpakpa"}'::jsonb, '[{"produit_id":"prod_colis","quantite":1}]'::jsonb, '', true, true, '{"latitude":6.37,"longitude":2.425}'::jsonb)$$,
  'commander « Colis à livrer » comme un produit');
reset role; select essai.personne();
select public.commande_pour_paiement(:'cmd', '97666020') as pp \gset
select essai.egal(:'g'::jsonb ->> 'genre_commande', 'colis', 'son genre : colis');
select essai.egal((:'g'::jsonb ->> 'total')::int, (:'pres'::jsonb ->> 'frais')::int, 'son total : les frais de la course, rien d''autre');
select essai.egal((:'g'::jsonb ->> 'acompte')::int, (:'g'::jsonb ->> 'total')::int, 'tout se paie en ligne');
select essai.egal((:'g'::jsonb ->> 'reste')::int, 0, 'rien à la livraison');
select essai.egal(:'g'::jsonb ->> 'etat', 'a_payer', 'elle attend son paiement');
select essai.egal(:'suivi'::text, 'a_payer', 'le client la suit avec son numéro');
select essai.verifie(:'pp'::jsonb is not null, 'le paiement la retrouve');
select essai.egal((select count(*)::int from public.commande_lignes where commande_id = :'cmd' and produit_id = 'prod_colis' and prix = 0), 1,
  'une seule ligne, « Colis à livrer », à 0 franc');
select essai.egal((select colis_fiche -> 'retrait' ->> 'tel' from public.commandes where id = :'cmd'), '0196000011', 'le numéro de la récupération, en chiffres');
select essai.egal((select client_adresse from public.commandes where id = :'cmd'), 'Akpakpa, face pharmacie', 'l''adresse de la commande : celle de la livraison');
select essai.verifie((select lieu_retrait from public.commandes where id = :'cmd') like 'Chez Koffi — Carrefour Agla, maison verte — Tél. +229 0196000011%À livrer à : Maman Sika — Akpakpa, face pharmacie — Tél. +229 0196000022',
  'BIZZOO Admin lit sur la commande où la prendre et à qui la porter');
select essai.egal((select client_id::text from public.commandes where id = :'cmd'), 'ffffffff-2222-2222-2222-222222222222', 'elle est à son compte');
select essai.egal(public.manquants_de_commande(:'cmd')::text, '[]', 'rien ne manque en stock : le paiement passera');
select essai.egal((select count(*)::int from public.notifications where commande_id = :'cmd' and type = 'course_proposee'), 0,
  'pas payée : aucun livreur n''est prévenu');

select essai.titre('4. Payée : prête sans boutique, proposée aux livreurs');
select public.marquer_payee(:'cmd', 'TRX-COLIS-1', (:'g'::jsonb ->> 'acompte')::int, 'feexpay') \gset
select essai.egal((select etat from public.commandes where id = :'cmd'), 'payee', 'elle est payée');
select essai.egal((select etat from public.commande_lignes where commande_id = :'cmd'), 'preparee', 'sa ligne est « prête » d''elle-même');
select essai.egal((select count(*)::int from public.notifications where commande_id = :'cmd' and type = 'commande_preparee'), 0,
  'le client ne reçoit pas « Votre colis est prêt » : rien ne se prépare');
select essai.egal((select count(*)::int from public.notifications
                    where commande_id = :'cmd' and type = 'course_proposee' and destinataire in (:L1::uuid, :L2::uuid)), 2,
  'les deux livreurs de BIZZOO reçoivent la demande');
select essai.verifie((select corps from public.notifications where commande_id = :'cmd' and type = 'course_proposee' limit 1)
                       like '%Récupérer : Chez Koffi — Carrefour Agla, maison verte%', 'l''alerte dit où récupérer');
select essai.verifie((select corps from public.notifications where commande_id = :'cmd' and type = 'course_proposee' limit 1)
                       like '%Livrer à : Maman Sika — Akpakpa, face pharmacie%', 'et à qui livrer');
select essai.verifie((select corps from public.notifications where commande_id = :'cmd' and type = 'course_proposee' limit 1)
                       like '%0196000022%', 'avec le numéro du destinataire, pas celui du payeur');
select essai.verifie((select corps from public.notifications where commande_id = :'cmd' and type = 'course_proposee' limit 1)
                       not like '%97666020%', 'le numéro du payeur n''y est pas');
select p.lat::text || ',' || p.lng::text as point from public.point_retrait_course(:'cmd') p \gset
select essai.egal(:'point'::text, '6.3654,2.4183', 'les livreurs les plus proches se mesurent depuis le lieu de récupération');

select essai.titre('5. Le livreur prend, part, remet ; le client confirme');
select essai.devenir(:L1::uuid); set role authenticated;
select (select x.fiche from public.courses_proposees() x where x.commande_id = :'cmd') as fd \gset
select public.prendre_course(:'cmd') as pris \gset
select (select to_jsonb(x) from public.mes_livraisons() x where x.commande_id = :'cmd') as ml \gset
select public.avancer_livraison(:'cmd', 'bou_colis', 'en_livraison') as parti \gset
select public.avancer_livraison(:'cmd', 'bou_colis', 'remise') as remis \gset
reset role; select essai.personne();
select essai.egal(:'fd'::jsonb -> 'retraits' -> 0 ->> 'boutique', 'Chez Koffi', 'sa fiche : récupérer chez Koffi');
select essai.verifie((:'fd'::jsonb -> 'retraits' -> 0 ->> 'latitude')::numeric = 6.3654, 'avec la position du lieu');
select essai.egal(:'fd'::jsonb -> 'livraison' ->> 'nom', 'Maman Sika', 'livrer à Maman Sika');
select essai.egal(:'fd'::jsonb -> 'livraison' ->> 'tel', '0196000022', 'à son numéro');
select essai.egal((:'fd'::jsonb ->> 'deja_paye')::int, (:'g'::jsonb ->> 'total')::int, 'la course est déjà payée en entier');
select essai.egal((:'fd'::jsonb ->> 'a_encaisser')::int, 0, 'rien à encaisser chez le destinataire');
select essai.egal(:'fd'::jsonb ->> 'lieu_retrait', '', 'le lieu n''est pas répété sur sa fiche');
select essai.verifie(:'ml'::jsonb is not null, 'la course est dans ses livraisons');
select essai.verifie(:'parti'::int >= 1, 'il part sans attendre une boutique');
select essai.verifie(:'remis'::int >= 1, 'il remet le colis');
select essai.egal((select etat from public.commande_lignes where commande_id = :'cmd'), 'remise', 'le colis est remis');
select essai.verifie((select count(*) from public.notifications where commande_id = :'cmd' and type = 'commande_remise'
                       and destinataire = :CLIENT::uuid) = 1, 'le client est prévenu que c''est livré');
select essai.verifie((select g.montant from public.gains_livreurs g where g.commande_id = :'cmd' and g.livreur_id = :L1::uuid) > 0,
  'le livreur touche sa part des frais');
select essai.devenir(:CLIENT::uuid); set role authenticated;
select public.confirmer_reception(:'cmd', 'bou_colis') as recu \gset
reset role; select essai.personne();
select essai.verifie(:'recu'::int >= 1, 'le client confirme « J''ai bien reçu »');

select essai.titre('6. La boutique de service reste fermée ; le genre ne se déclare pas');
select essai.devenir(:SUP::uuid); set role authenticated;
update public.boutiques set actif = true where id = 'bou_colis';
update public.produits set prix = 500 where id = 'prod_colis';
reset role; select essai.personne();
select essai.egal((select actif::text from public.boutiques where id = 'bou_colis'), 'false', 'ouverte par erreur, elle reste fermée');
select essai.egal((select prix::int from public.produits where id = 'prod_colis'), 0, 'sa ligne reste à 0 franc');
select essai.egal((select count(*)::int from public.produits p join public.boutiques b on b.id = p.boutique_id
                    where b.actif and p.id = 'prod_colis'), 0, '« Colis à livrer » n''est dans aucune boutique ouverte');
select essai.egal((select genre_commande from public.commandes where id <> :'cmd' order by cree_le desc limit 1), 'produits',
  'une commande ordinaire reste une commande de produits');

select essai.titre('7. (4.14.0) La distance par la route, pour un colis');
delete from public.distances_route;
delete from public.routes_colis_comptes;
set role authenticated;
select essai.refuse($$select public.route_connue_colis('ffffffff-2222-2222-2222-222222222222', 6.3654, 2.3783, 6.3601, 2.4612)$$,
  'un compte demande lui-même si une route est connue');
select essai.refuse($$select public.enregistrer_route_colis('ffffffff-2222-2222-2222-222222222222', 6.3654, 2.3783, 6.3601, 2.4612, 100)$$,
  'un compte écrit lui-même une distance');
select essai.refuse($$select * from public.routes_colis_comptes$$, 'un compte lit le compteur');
reset role;
select essai.egal(public.route_connue_colis(:CLIENT::uuid, 6.3654, 2.3783, 6.3601, 2.4612) ->> 'distance_m', null,
  'un trajet jamais mesuré : pas de distance');
select essai.egal(public.route_connue_colis(:CLIENT::uuid, 6.3654, 2.3783, 6.3601, 2.4612) ->> 'plafond_atteint', 'false',
  'et le plafond n''est pas atteint');
select essai.egal(public.route_connue_colis(null, 6.3654, 2.3783, 6.3601, 2.4612) ->> 'invalide', 'true', 'sans compte : refusé');
select essai.egal(public.route_connue_colis(:CLIENT::uuid, 48.85, 2.35, 6.3601, 2.4612) ->> 'invalide', 'true',
  'un départ à l''autre bout du monde : refusé');
select essai.egal(public.route_connue_colis(:CLIENT::uuid, 6.3654, 2.3783, 9.34, 2.63) ->> 'invalide', 'true',
  'une arrivée à plus de 150 km de BIZZOO : refusée');
select essai.egal(public.enregistrer_route_colis(:CLIENT::uuid, 48.85, 2.35, 6.3601, 2.4612, 5000) ->> 'ok', 'false',
  'et rien ne s''écrit pour un tel trajet');
select public.devis_colis(6.3654, 2.3783, 6.3601, 2.4612, 'moto') as avant \gset
select essai.egal(:'avant'::jsonb ->> 'calcul', 'vol_oiseau', 'sans route connue : le devis est estimé');
select essai.egal(public.enregistrer_route_colis(:CLIENT::uuid, 6.3654, 2.3783, 6.3601, 2.4612, 17400) ->> 'ok', 'true',
  'le serveur écrit le trajet que Google a rendu');
select public.devis_colis(6.3654, 2.3783, 6.3601, 2.4612, 'moto') as apres \gset
select essai.egal(:'apres'::jsonb ->> 'calcul', 'route', 'le devis passe par la route');
select essai.egal((:'apres'::jsonb ->> 'distance_km')::numeric, 17.4, '17,4 km, ceux de la route');
select essai.egal((:'apres'::jsonb ->> 'frais')::int,
  (select moto_forfait + ceil(17.4 - livraison_rayon_km)::int * moto_prix_km from public.paiement where id = 1),
  'et le prix suit la route');
select essai.egal((public.route_connue_colis(:CLIENT::uuid, 6.36541, 2.37831, 6.36011, 2.46121) ->> 'distance_m')::int, 17400,
  'à quelques mètres près, le trajet est déjà connu : Google n''est pas rappelé');
select essai.egal((select nombre from public.routes_colis_comptes where compte = :CLIENT::uuid and jour = current_date), 1,
  'le trajet est compté sur le compte');
update public.routes_colis_comptes set nombre = 40 where compte = :CLIENT::uuid;
select essai.egal(public.route_connue_colis(:CLIENT::uuid, 6.3654, 2.3783, 6.4000, 2.4000) ->> 'plafond_atteint', 'true',
  '40 trajets nouveaux dans la journée : le compte attend demain');
select essai.egal(public.route_connue_colis(:L1::uuid, 6.3654, 2.3783, 6.4000, 2.4000) ->> 'plafond_atteint', 'false',
  'un autre compte n''est pas touché');
select essai.egal((public.route_connue_colis(:CLIENT::uuid, 6.3654, 2.3783, 6.3601, 2.4612) ->> 'plafond_atteint'), 'false',
  'et un trajet déjà connu se relit toujours');
delete from public.distances_route;
delete from public.routes_colis_comptes;
