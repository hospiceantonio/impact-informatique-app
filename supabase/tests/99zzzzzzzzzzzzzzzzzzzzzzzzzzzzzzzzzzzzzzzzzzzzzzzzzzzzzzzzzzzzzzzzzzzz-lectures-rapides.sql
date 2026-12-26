-- =========================================================
-- Les lectures rapides (4.18.0)
--
-- « (select …) » autour des droits : ils se vérifient une fois par
-- lecture. Ce qu'on prouve : CHAQUE compte de la base d'essai voit
-- exactement les mêmes fiches, comptes et commandes qu'avec les règles
-- d'avant — ni une de plus, ni une de moins.
-- =========================================================

\set ON_ERROR_STOP on
\set QUIET on
\pset tuples_only on
\pset format unaligned
set client_min_messages = notice;

select essai.titre('Chaque compte voit la même chose qu''avant');
create table essai.vues_regles (regle text, qui uuid, quoi text, id text);
grant all on essai.vues_regles to authenticated;
grant usage on schema essai to authenticated;
create function pg_temp.relever(laquelle text) returns void language plpgsql as $$
declare u uuid;
begin
  for u in select id from auth.users loop
    perform essai.devenir(u);
    set local role authenticated;
    insert into essai.vues_regles select laquelle, u, 'profils', p.id::text from public.profils p;
    insert into essai.vues_regles select laquelle, u, 'commandes', c.id::text from public.commandes c;
    insert into essai.vues_regles select laquelle, u, 'clients', c.id::text from public.clients c;
    reset role;
  end loop;
  perform essai.personne();
end $$;
begin;
select pg_temp.relever('neuve');
drop policy "profils lecture" on public.profils;
drop policy "commandes lecture" on public.commandes;
drop policy "clients lecture" on public.clients;
create policy "profils lecture" on public.profils
  for select to authenticated using (
    id = auth.uid()
    or public.est_super()
    or (public.est_admin() and boutique_id is not null
        and boutique_id = public.boutique_du_compte())
    or (public.est_admin() and role = 'moderateur' and not actif
        and boutique_id is null and cree_le > now() - interval '15 minutes')
    -- L'administrateur de BIZZOO voit tous les livreurs (3.59.0).
    or (public.est_admin_bizzoo() and role = 'livreur')
    -- (3.63.0) Et les modérateurs qu'il a créés. Les colonnes de la LIGNE,
    -- pas une relecture de la table : à la création, la ligne neuve doit se
    -- lire alors que la table garde encore l'ancienne.
    or (public.est_admin_bizzoo() and role = 'moderateur' and cree_par = auth.uid())
    -- (3.81.0) Et les vendeurs : il en crée.
    or (public.est_admin_bizzoo() and role = 'vendeur'));
create policy "commandes lecture" on public.commandes
  for select to authenticated using (
    public.est_super()
    or public.droit_enseigne('commandes')
    or (public.est_equipe() and not public.est_compte_enseigne() and exists (
          select 1 from public.commande_lignes l
           where l.commande_id = commandes.id
             and l.boutique_id = public.boutique_du_compte())));
create policy "clients lecture" on public.clients
  for select to authenticated using (id = auth.uid() or public.est_super());
select pg_temp.relever('avant');
select essai.egal((select count(*)::int from (
  (select qui, quoi, id from essai.vues_regles where regle = 'neuve' except select qui, quoi, id from essai.vues_regles where regle = 'avant')
  union all
  (select qui, quoi, id from essai.vues_regles where regle = 'avant' except select qui, quoi, id from essai.vues_regles where regle = 'neuve')) d),
  0, 'aucune différence entre les deux règles');
-- L'essai ne vaut que si les rangs sont là, et voient des choses différentes.
select essai.egal((select string_agg(distinct p.role || case when p.boutique_id is null then '' else '+b' end, ',')
    from public.profils p join essai.vues_regles v on v.qui = p.id and v.regle = 'avant' and v.quoi = 'commandes' where p.actif)
  ~ 'administrateur\+b.*superadministrateur', true, 'des commandes vues par une boutique et par l''enseigne');
select essai.egal((select count(distinct n) > 3 from (select qui, count(*) n from essai.vues_regles
    where regle = 'avant' and quoi = 'profils' group by qui) x), true, 'des vues différentes selon le rang');
do $$ declare r record; begin
  for r in select p.role, p.boutique_id is not null b, count(distinct p.id) n, max(v.nb) m from public.profils p
    join (select qui, count(*) nb from essai.vues_regles where regle='avant' group by qui) v on v.qui = p.id
    where p.actif group by 1,2 order by 1,2 loop
    raise notice '        % (boutique : %) : % comptes, jusqu''à % lignes vues', r.role, r.b, r.n, r.m;
  end loop; end $$;
rollback;
drop table essai.vues_regles;
