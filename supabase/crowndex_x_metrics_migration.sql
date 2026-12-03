-- Add metrics fields and clear them when an existing project's X post changes.
begin;

alter table public.portfolio_works
  add column if not exists x_views bigint,
  add column if not exists x_likes bigint,
  add column if not exists x_comments bigint,
  add column if not exists x_reposts bigint,
  add column if not exists x_bookmarks bigint,
  add column if not exists x_published_at timestamptz,
  add column if not exists x_metrics_fetched_at timestamptz,
  add column if not exists x_metrics_source text not null default '';

create or replace function public.crowndex_reset_x_metrics_on_post_change()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if substring(new.url from '(?i)/status/([0-9]+)(?:[/?#]|$)')
     is distinct from substring(old.url from '(?i)/status/([0-9]+)(?:[/?#]|$)') then
    new.x_views := null;
    new.x_likes := null;
    new.x_comments := null;
    new.x_reposts := null;
    new.x_bookmarks := null;
    new.x_published_at := null;
    new.x_metrics_fetched_at := null;
    new.x_metrics_source := '';
  end if;
  return new;
end;
$$;

drop trigger if exists crowndex_reset_x_metrics_on_post_change on public.portfolio_works;
create trigger crowndex_reset_x_metrics_on_post_change
before update of url on public.portfolio_works
for each row
when (old.url is distinct from new.url)
execute function public.crowndex_reset_x_metrics_on_post_change();

comment on column public.portfolio_works.x_metrics_fetched_at is
  'Last successful public X engagement refresh for this project.';

commit;
