
-- Auditor Pro: revisar, fazer backup e executar no SQL Editor do seu projeto.
-- Crie primeiro a conta do gerente em Authentication > Users.
begin;

create table if not exists public.auditor_pro_profiles (
  id uuid primary key references auth.users(id) on delete cascade,
  email text not null default '',
  nome text not null default '',
  matricula text not null default '',
  cargo text not null default 'Vistoriador',
  acesso text not null default 'funcionario' check (acesso in ('funcionario','gerente')),
  ativo boolean not null default true,
  pode_laudo boolean not null default true
);
create unique index if not exists auditor_pro_matricula_unique
  on public.auditor_pro_profiles (matricula) where matricula <> '';

create table if not exists public.auditor_pro_workspaces (
  owner_id uuid primary key references auth.users(id) on delete cascade,
  dados jsonb not null default '{}'::jsonb check (jsonb_typeof(dados) = 'object'),
  revision bigint not null default 1 check (revision > 0),
  updated_at timestamptz not null default now()
);

create or replace function public.auditor_pro_sync_auth_profile()
returns trigger language plpgsql security definer set search_path = '' as $$
begin
  insert into public.auditor_pro_profiles (id,email,nome)
  values (new.id,coalesce(new.email,''),coalesce(new.raw_user_meta_data ->> 'name',split_part(coalesce(new.email,''),'@',1)))
  on conflict (id) do update set email = excluded.email;
  return new;
end;
$$;
revoke all on function public.auditor_pro_sync_auth_profile() from public,anon,authenticated;
drop trigger if exists auditor_pro_auth_profile on auth.users;
create trigger auditor_pro_auth_profile after insert or update of email on auth.users
  for each row execute function public.auditor_pro_sync_auth_profile();

insert into public.auditor_pro_profiles (id,email,nome)
select id,coalesce(email,''),coalesce(raw_user_meta_data ->> 'name',split_part(coalesce(email,''),'@',1)) from auth.users
on conflict (id) do update set email = excluded.email;

update public.auditor_pro_profiles set acesso='gerente',ativo=true,pode_laudo=true
where lower(email)=lower('caio.ana63@gmail.com');
do $$
begin
  if not exists (select 1 from public.auditor_pro_profiles where lower(email)=lower('caio.ana63@gmail.com') and acesso='gerente') then
    raise exception 'Crie primeiro o usuario do gerente em Authentication > Users e confira o email informado.';
  end if;
end;
$$;

create schema if not exists auditor_pro_private;
revoke all on schema auditor_pro_private from public,anon;
grant usage on schema auditor_pro_private to authenticated;

create or replace function auditor_pro_private.active_user()
returns boolean language sql stable security definer set search_path = '' as $$
  select exists (select 1 from public.auditor_pro_profiles where id=(select auth.uid()) and ativo=true);
$$;
create or replace function auditor_pro_private.is_manager()
returns boolean language sql stable security definer set search_path = '' as $$
  select exists (select 1 from public.auditor_pro_profiles where id=(select auth.uid()) and acesso='gerente' and ativo=true);
$$;
revoke all on function auditor_pro_private.active_user() from public,anon;
revoke all on function auditor_pro_private.is_manager() from public,anon;
grant execute on function auditor_pro_private.active_user() to authenticated;
grant execute on function auditor_pro_private.is_manager() to authenticated;

alter table public.auditor_pro_profiles enable row level security;
alter table public.auditor_pro_workspaces enable row level security;
revoke all on public.auditor_pro_profiles from public,anon,authenticated;
revoke all on public.auditor_pro_workspaces from public,anon,authenticated;
grant select on public.auditor_pro_profiles to authenticated;
grant update (nome,matricula,cargo,acesso,ativo,pode_laudo) on public.auditor_pro_profiles to authenticated;
grant select,insert,update on public.auditor_pro_workspaces to authenticated;
grant all on public.auditor_pro_profiles,public.auditor_pro_workspaces to service_role;

drop policy if exists auditor_pro_profile_select on public.auditor_pro_profiles;
create policy auditor_pro_profile_select on public.auditor_pro_profiles for select to authenticated
  using (id=(select auth.uid()) or (select auditor_pro_private.is_manager()));
drop policy if exists auditor_pro_profile_update on public.auditor_pro_profiles;
create policy auditor_pro_profile_update on public.auditor_pro_profiles for update to authenticated
  using ((select auditor_pro_private.is_manager())) with check ((select auditor_pro_private.is_manager()));

drop policy if exists auditor_pro_workspace_select on public.auditor_pro_workspaces;
create policy auditor_pro_workspace_select on public.auditor_pro_workspaces for select to authenticated
  using ((owner_id=(select auth.uid()) and (select auditor_pro_private.active_user())) or (select auditor_pro_private.is_manager()));
drop policy if exists auditor_pro_workspace_insert on public.auditor_pro_workspaces;
create policy auditor_pro_workspace_insert on public.auditor_pro_workspaces for insert to authenticated
  with check (owner_id=(select auth.uid()) and (select auditor_pro_private.active_user()));
drop policy if exists auditor_pro_workspace_update on public.auditor_pro_workspaces;
create policy auditor_pro_workspace_update on public.auditor_pro_workspaces for update to authenticated
  using (owner_id=(select auth.uid()) and (select auditor_pro_private.active_user()))
  with check (owner_id=(select auth.uid()) and (select auditor_pro_private.active_user()));

create or replace function public.auditor_pro_touch_workspace()
returns trigger language plpgsql set search_path = '' as $$
begin
  new.updated_at=now();
  return new;
end;
$$;
revoke all on function public.auditor_pro_touch_workspace() from public,anon,authenticated;
drop trigger if exists auditor_pro_workspace_touch on public.auditor_pro_workspaces;
create trigger auditor_pro_workspace_touch before update on public.auditor_pro_workspaces
  for each row execute function public.auditor_pro_touch_workspace();

-- Cada arquivo privado fica em UID_DO_DONO/nome-do-laudo.pdf.
insert into storage.buckets (id,name,public,file_size_limit,allowed_mime_types)
values ('auditor-pro-laudos','auditor-pro-laudos',false,20971520,array['application/pdf'])
on conflict (id) do update set public=false,file_size_limit=20971520,allowed_mime_types=array['application/pdf'];

drop policy if exists auditor_pro_pdf_select on storage.objects;
create policy auditor_pro_pdf_select on storage.objects for select to authenticated
  using (bucket_id='auditor-pro-laudos' and ((select auditor_pro_private.is_manager()) or
    ((storage.foldername(name))[1]=(select auth.uid())::text and (select auditor_pro_private.active_user()))));
drop policy if exists auditor_pro_pdf_insert on storage.objects;
create policy auditor_pro_pdf_insert on storage.objects for insert to authenticated
  with check (bucket_id='auditor-pro-laudos' and (storage.foldername(name))[1]=(select auth.uid())::text and (select auditor_pro_private.active_user()));
drop policy if exists auditor_pro_pdf_update on storage.objects;
create policy auditor_pro_pdf_update on storage.objects for update to authenticated
  using (bucket_id='auditor-pro-laudos' and (storage.foldername(name))[1]=(select auth.uid())::text and (select auditor_pro_private.active_user()))
  with check (bucket_id='auditor-pro-laudos' and (storage.foldername(name))[1]=(select auth.uid())::text and (select auditor_pro_private.active_user()));

-- Guardas restritivas evitam que politicas antigas permissivas exponham estes buckets.
drop policy if exists auditor_pro_storage_anon_guard on storage.objects;
create policy auditor_pro_storage_anon_guard on storage.objects as restrictive for all to anon
  using (bucket_id not in ('auditor-pro-laudos','laudos'))
  with check (bucket_id not in ('auditor-pro-laudos','laudos'));
drop policy if exists auditor_pro_storage_auth_guard on storage.objects;
create policy auditor_pro_storage_auth_guard on storage.objects as restrictive for all to authenticated
  using (case
    when bucket_id='laudos' then (select auditor_pro_private.is_manager())
    when bucket_id='auditor-pro-laudos' then (select auditor_pro_private.is_manager()) or
      ((storage.foldername(name))[1]=(select auth.uid())::text and (select auditor_pro_private.active_user()))
    else true end)
  with check (bucket_id not in ('auditor-pro-laudos','laudos') or
    (bucket_id='auditor-pro-laudos' and (storage.foldername(name))[1]=(select auth.uid())::text and (select auditor_pro_private.active_user())));
update storage.buckets set public=false where id='laudos';
drop policy if exists auditor_pro_legacy_pdf_manager on storage.objects;
create policy auditor_pro_legacy_pdf_manager on storage.objects for select to authenticated
  using (bucket_id='laudos' and (select auditor_pro_private.is_manager()));

-- A linha antiga id=1 nao possui dono: manter o backup, fechar o acesso da API.
do $$
begin
  if to_regclass('public.auditorias') is not null then
    execute 'alter table public.auditorias enable row level security';
    execute 'revoke all on public.auditorias from public,anon,authenticated';
    execute 'drop policy if exists auditor_pro_legacy_lock on public.auditorias';
    execute 'create policy auditor_pro_legacy_lock on public.auditorias as restrictive for all to anon,authenticated using (false) with check (false)';
  end if;
end;
$$;
commit;

-- Validacao obrigatoria antes do uso real:
-- 1. Funcionario A salva uma vistoria. Funcionario B nao pode consulta-la pela API.
-- 2. Gerente consulta A e B; funcionario nao altera seu proprio acesso para gerente.
-- 3. PDF privado de A falha sem login e para B; gerente pode acessa-lo.
-- 4. Guarde o backup antigo; nao atribua dados compartilhados automaticamente.
