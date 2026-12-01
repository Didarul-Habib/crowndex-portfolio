-- CrownDEX Media Library + Personal Discord Link
-- Additive migration. Run once in Supabase Dashboard -> SQL Editor.
-- Keeps the existing tables, storage bucket, admin authentication and RLS model.

begin;

-- Store the owner's personal Discord profile URL beside the existing X/Telegram links.
alter table public.site_settings
  add column if not exists discord_url text not null default '';

-- Storage.list() requires SELECT permission on storage.objects.
-- Restrict listing to authenticated CrownDEX administrators.
drop policy if exists "CDX admins list portfolio media" on storage.objects;
create policy "CDX admins list portfolio media"
  on storage.objects
  for select
  to authenticated
  using (
    bucket_id = 'portfolio-media'
    and (select public.cdx_is_admin())
  );

-- Allow administrators to remove unused objects from the Media Library.
-- The Admin Studio also checks portfolio/profile/site references before enabling deletion.
drop policy if exists "CDX admins delete portfolio media" on storage.objects;
create policy "CDX admins delete portfolio media"
  on storage.objects
  for delete
  to authenticated
  using (
    bucket_id = 'portfolio-media'
    and (select public.cdx_is_admin())
  );

commit;
