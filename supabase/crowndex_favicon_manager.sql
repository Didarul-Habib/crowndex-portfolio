-- CrownDEX Favicon Manager v2
-- Additive change only: stores the public URL of an optional custom browser favicon.
-- Favicon images are uploaded to the existing portfolio-media/profile/ folder,
-- which is already covered by the approved CrownDEX studio media upload policy.

begin;

alter table public.site_settings
  add column if not exists favicon_url text not null default '';

comment on column public.site_settings.favicon_url is
  'Optional public image URL used as the CrownDEX browser favicon; empty falls back to avatar_url, while /favicon.svg forces the built-in icon.';

commit;
