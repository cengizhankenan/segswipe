-- =====================================================================
-- SegSwipe — veritabanı şeması, fonksiyonlar ve güvenlik (RLS)
--
-- Supabase panelinde: SQL Editor → New query → bu dosyanın tamamını
-- yapıştır → Run. Dosya tekrar tekrar çalıştırılabilir (idempotent).
--
-- Güvenlik modeli:
--   * Tarayıcı Supabase'e HİÇ doğrudan bağlanmaz. Tüm okuma/yazma,
--     Next.js sunucusundaki API route'larından service_role anahtarıyla yapılır.
--   * Bu yüzden tüm tablolarda RLS açık ve anon/authenticated için HİÇBİR
--     politika yok → anon anahtarı sızsa bile tablolar okunamaz/yazılamaz.
--   * Fonksiyonların EXECUTE yetkisi PUBLIC/anon/authenticated'dan alınır.
--   * Storage bucket'ı private; görseller kısa ömürlü signed URL ile gelir.
-- =====================================================================

-- ---------------------------------------------------------------------
-- Tablolar
-- ---------------------------------------------------------------------

create table if not exists public.samples (
  id           bigint generated always as identity primary key,
  image_path   text not null unique,          -- Storage içindeki yol: images/<sekans>/.../0000.jpg
  mask_path    text not null,                 -- Storage içindeki yol: masks/<sekans>/.../0000.png (RGBA, renkli)
  split        text not null default 'train', -- train / val / ...
  sequence     text,                          -- ör. 1017_0040
  meta         jsonb not null default '{}'::jsonb, -- nesne sayıları vb.
  sort_key     double precision not null default random(), -- dağıtım sırası (sekanslar karışsın)
  vote_count   integer not null default 0,    -- votes tablosundan türetilir, fonksiyonlar günceller
  final_label  text check (final_label in ('good', 'bad', 'unsure')), -- admin'in nihai kararı (varsa oyları ezer)
  final_by     text,
  final_at     timestamptz,
  created_at   timestamptz not null default now()
);

create table if not exists public.votes (
  id          bigint generated always as identity primary key,
  sample_id   bigint not null references public.samples(id) on delete cascade,
  reviewer    text not null check (char_length(reviewer) between 1 and 40),
  label       text not null check (label in ('good', 'bad', 'unsure')),
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now(),
  constraint votes_one_per_reviewer unique (sample_id, reviewer)
);

-- Kısa süreli kilitler: "bu örnek şu an şu kişinin ekranında".
-- 2 oylu modda bir örneğe aynı anda en fazla (gereken oy - mevcut oy) kadar
-- farklı kişi düşebilmeli; bu yüzden samples'ta tek bir assigned_to sütunu
-- yerine ayrı tablo kullanıyoruz.
create table if not exists public.assignments (
  sample_id    bigint not null references public.samples(id) on delete cascade,
  reviewer     text not null,
  assigned_at  timestamptz not null default now(),
  primary key (sample_id, reviewer)
);

create index if not exists samples_queue_idx  on public.samples (vote_count desc, sort_key) where final_label is null;
create index if not exists votes_reviewer_idx on public.votes (reviewer, updated_at desc);
create index if not exists assignments_time_idx on public.assignments (assigned_at);

-- ---------------------------------------------------------------------
-- RLS: açık, politika yok → sadece service_role (RLS'i atlar) erişir.
-- ---------------------------------------------------------------------
alter table public.samples     enable row level security;
alter table public.votes       enable row level security;
alter table public.assignments enable row level security;

-- ---------------------------------------------------------------------
-- Yardımcı: bir örneğin vote_count'unu votes tablosundan yeniden hesapla.
-- Çağıran, ilgili samples satırını önceden FOR UPDATE ile kilitlemiş olmalı.
-- ---------------------------------------------------------------------
create or replace function public._refresh_vote_count(p_sample_id bigint)
returns integer
language sql
set search_path = ''
as $$
  update public.samples s
     set vote_count = (select count(*) from public.votes v where v.sample_id = s.id)
   where s.id = p_sample_id
  returning vote_count;
$$;

-- ---------------------------------------------------------------------
-- claim_samples: kullanıcıya sıradaki örnekleri ver (ön yükleme için birden çok).
--
-- Dönen küme = kullanıcının hâlihazırda tuttuğu (süresi dolmamış) kilitler
-- + toplam p_count olacak kadar yeni örnek. Böylece istemci her oydan sonra
-- aynı çağrıyı yapar; elindeki kilitler tazelenir, eksikler tamamlanır.
--
-- Uygun örnek:
--   * admin nihai kararı yok,
--   * vote_count < p_required,
--   * bu kullanıcı oylamamış ve zaten onda değil,
--   * vote_count + (başkalarındaki aktif kilit sayısı) < p_required
--     (1 oylu modda: kimsede kilitli değil; 2 oylu modda: en fazla 1 kişide)
--
-- Race condition: tüm claim çağrıları transaction düzeyinde bir advisory
-- lock ile sıraya girer. Claim birkaç milisaniye sürdüğü için 15 kişilik
-- ekipte bu darboğaz yaratmaz, ama iki kişinin aynı anda aynı "boş" örneği
-- alması kesin olarak imkânsız hale gelir. Oy verme (cast_vote) oy ekleme +
-- vote_count + kilit silmeyi tek transaction'da yaptığı için, claim her
-- zaman tutarlı bir durum görür (oy ya sayılmıştır ya da kilit hâlâ vardır).
-- ---------------------------------------------------------------------
create or replace function public.claim_samples(
  p_reviewer     text,
  p_count        integer default 3,
  p_required     integer default 2,
  p_lock_seconds integer default 120
)
returns setof public.samples
language plpgsql
set search_path = ''
as $$
declare
  v_cutoff timestamptz := now() - make_interval(secs => p_lock_seconds);
  v_held   integer;
begin
  if p_reviewer is null or char_length(p_reviewer) = 0 then
    raise exception 'reviewer boş olamaz';
  end if;
  p_count := least(greatest(p_count, 1), 10);

  perform pg_advisory_xact_lock(hashtext('segswipe.claim_samples'));

  -- Süresi dolmuş kilitleri temizle
  delete from public.assignments where assigned_at < v_cutoff;

  -- Bu kullanıcının hâlâ geçerli kilitlerini tazele (oylanmış / kapanmış / oyu dolmuş olanları at)
  delete from public.assignments a
   using public.samples s
   where a.sample_id = s.id
     and a.reviewer = p_reviewer
     and (s.final_label is not null
          or s.vote_count >= p_required
          or exists (select 1 from public.votes v where v.sample_id = s.id and v.reviewer = p_reviewer));

  update public.assignments set assigned_at = now() where reviewer = p_reviewer;
  select count(*) into v_held from public.assignments where reviewer = p_reviewer;

  if v_held < p_count then
    insert into public.assignments (sample_id, reviewer, assigned_at)
    select s.id, p_reviewer, now()
      from public.samples s
     where s.final_label is null
       and s.vote_count < p_required
       and not exists (select 1 from public.votes v
                        where v.sample_id = s.id and v.reviewer = p_reviewer)
       and not exists (select 1 from public.assignments a
                        where a.sample_id = s.id and a.reviewer = p_reviewer)
       and s.vote_count + (select count(*) from public.assignments a
                            where a.sample_id = s.id and a.reviewer <> p_reviewer) < p_required
     -- Önce oyu olan (yarım kalmış) örnekler → ikinci oylar çabuk tamamlansın
     order by s.vote_count desc, s.sort_key
     limit p_count - v_held;
  end if;

  return query
    select s.*
      from public.assignments a
      join public.samples s on s.id = a.sample_id
     where a.reviewer = p_reviewer
     order by s.vote_count desc, s.sort_key;
end;
$$;

-- ---------------------------------------------------------------------
-- cast_vote: oy ver ya da mevcut oyu değiştir (aynı kişi + aynı örnek = tek satır).
-- ---------------------------------------------------------------------
create or replace function public.cast_vote(
  p_sample_id bigint,
  p_reviewer  text,
  p_label     text
)
returns public.votes
language plpgsql
set search_path = ''
as $$
declare
  v_vote public.votes;
begin
  if p_label not in ('good', 'bad', 'unsure') then
    raise exception 'geçersiz etiket: %', p_label;
  end if;

  -- Aynı örneğe gelen eşzamanlı oyları sıraya sok
  perform 1 from public.samples where id = p_sample_id for update;
  if not found then
    raise exception 'örnek bulunamadı: %', p_sample_id using errcode = 'P0002';
  end if;

  insert into public.votes (sample_id, reviewer, label)
  values (p_sample_id, p_reviewer, p_label)
  on conflict (sample_id, reviewer)
  do update set label = excluded.label, updated_at = now()
  returning * into v_vote;

  perform public._refresh_vote_count(p_sample_id);
  delete from public.assignments where sample_id = p_sample_id and reviewer = p_reviewer;

  return v_vote;
end;
$$;

-- ---------------------------------------------------------------------
-- undo_last_vote: kullanıcının en son verdiği/değiştirdiği oyu sil, örneği
-- ona tekrar kilitle ve örneği döndür (istemci tekrar gösterir).
-- Arka arkaya çağrılırsa geriye doğru birer birer gider.
-- ---------------------------------------------------------------------
create or replace function public.undo_last_vote(p_reviewer text)
returns setof public.samples
language plpgsql
set search_path = ''
as $$
declare
  v_sample_id bigint;
begin
  select sample_id into v_sample_id
    from public.votes
   where reviewer = p_reviewer
   order by updated_at desc, id desc
   limit 1;

  if v_sample_id is null then
    return;  -- geri alınacak oy yok
  end if;

  perform 1 from public.samples where id = v_sample_id for update;
  delete from public.votes where sample_id = v_sample_id and reviewer = p_reviewer;
  perform public._refresh_vote_count(v_sample_id);

  insert into public.assignments (sample_id, reviewer, assigned_at)
  values (v_sample_id, p_reviewer, now())
  on conflict (sample_id, reviewer) do update set assigned_at = now();

  return query select * from public.samples where id = v_sample_id;
end;
$$;

-- ---------------------------------------------------------------------
-- release_assignments: kullanıcı çıkış yapınca kilitlerini bırak.
-- ---------------------------------------------------------------------
create or replace function public.release_assignments(p_reviewer text)
returns void
language sql
set search_path = ''
as $$
  delete from public.assignments where reviewer = p_reviewer;
$$;

-- ---------------------------------------------------------------------
-- progress: üst çubuktaki sayılar.
-- ---------------------------------------------------------------------
create or replace function public.progress(p_reviewer text, p_required integer default 2)
returns table (
  my_votes           bigint,  -- benim verdiğim oy sayısı
  remaining_for_me   bigint,  -- benim hâlâ oylayabileceğim, tamamlanmamış örnek
  total_samples      bigint,
  completed_samples  bigint,  -- yeterli oyu olan ya da admin kararı verilmiş örnek
  total_votes        bigint
)
language sql
stable
set search_path = ''
as $$
  select
    (select count(*) from public.votes where reviewer = p_reviewer),
    (select count(*) from public.samples s
      where s.final_label is null and s.vote_count < p_required
        and not exists (select 1 from public.votes v where v.sample_id = s.id and v.reviewer = p_reviewer)),
    (select count(*) from public.samples),
    (select count(*) from public.samples where final_label is not null or vote_count >= p_required),
    (select count(*) from public.votes);
$$;

-- ---------------------------------------------------------------------
-- reviewer_stats: admin sayfası — kişi bazında oy dağılımı.
-- ---------------------------------------------------------------------
create or replace function public.reviewer_stats()
returns table (
  reviewer   text,
  total      bigint,
  good       bigint,
  bad        bigint,
  unsure     bigint,
  last_vote  timestamptz
)
language sql
stable
set search_path = ''
as $$
  select reviewer,
         count(*),
         count(*) filter (where label = 'good'),
         count(*) filter (where label = 'bad'),
         count(*) filter (where label = 'unsure'),
         max(updated_at)
    from public.votes
   group by reviewer
   order by count(*) desc, reviewer;
$$;

-- ---------------------------------------------------------------------
-- sample_results: her örnek için oylar + nihai karar.
--
-- status:
--   admin     → admin nihai kararı verdi (decision = final_label)
--   pending   → hiç oy yok
--   partial   → oy var ama p_required'a ulaşmadı (decision = şimdilik o oy)
--   disputed  → oylar birbirini tutmuyor (decision = null)
--   agreed    → yeterli oy var ve hepsi aynı (decision = o etiket)
--
-- p_status null ise tüm örnekler; sayfalama PostgREST .range() ile yapılır
-- (Supabase API tek seferde en fazla 1000 satır döndürür).
-- ---------------------------------------------------------------------
create or replace function public.sample_results(
  p_required integer default 2,
  p_status   text default null
)
returns table (
  sample_id   bigint,
  image_path  text,
  mask_path   text,
  split       text,
  sequence    text,
  vote_count  bigint,
  good        bigint,
  bad         bigint,
  unsure      bigint,
  votes       jsonb,
  final_label text,
  status      text,
  decision    text
)
language sql
stable
set search_path = ''
as $$
  with agg as (
    select s.id, s.image_path, s.mask_path, s.split, s.sequence, s.final_label,
           count(v.id)                                   as n,
           count(v.id) filter (where v.label = 'good')   as good,
           count(v.id) filter (where v.label = 'bad')    as bad,
           count(v.id) filter (where v.label = 'unsure') as unsure,
           count(distinct v.label)                       as n_distinct,
           coalesce(jsonb_object_agg(v.reviewer, v.label) filter (where v.id is not null), '{}'::jsonb) as votes,
           min(v.label)                                  as any_label
      from public.samples s
      left join public.votes v on v.sample_id = s.id
     group by s.id
  ), classified as (
    select a.*,
           case
             when a.final_label is not null then 'admin'
             when a.n = 0                   then 'pending'
             when a.n_distinct > 1          then 'disputed'
             when a.n < p_required          then 'partial'
             else 'agreed'
           end as status
      from agg a
  )
  select c.id, c.image_path, c.mask_path, c.split, c.sequence,
         c.n, c.good, c.bad, c.unsure, c.votes, c.final_label, c.status,
         case c.status
           when 'admin'    then c.final_label
           when 'disputed' then null
           when 'pending'  then null
           else c.any_label
         end as decision
    from classified c
   where p_status is null or c.status = p_status
   order by c.id;
$$;

-- ---------------------------------------------------------------------
-- status_counts: admin özeti için durum başına örnek sayısı.
-- ---------------------------------------------------------------------
create or replace function public.status_counts(p_required integer default 2)
returns table (status text, decision text, n bigint)
language sql
stable
set search_path = ''
as $$
  select status, decision, count(*)
    from public.sample_results(p_required, null)
   group by status, decision
   order by status, decision;
$$;

-- ---------------------------------------------------------------------
-- set_final_label: admin nihai kararı (null → kararı kaldır).
-- reset_sample: örneğin oylarını ve admin kararını sil → tekrar kuyruğa girer.
-- ---------------------------------------------------------------------
create or replace function public.set_final_label(p_sample_id bigint, p_label text, p_by text)
returns void
language plpgsql
set search_path = ''
as $$
begin
  if p_label is not null and p_label not in ('good', 'bad', 'unsure') then
    raise exception 'geçersiz etiket: %', p_label;
  end if;
  update public.samples
     set final_label = p_label,
         final_by    = case when p_label is null then null else p_by end,
         final_at    = case when p_label is null then null else now() end
   where id = p_sample_id;
end;
$$;

create or replace function public.reset_sample(p_sample_id bigint)
returns void
language plpgsql
set search_path = ''
as $$
begin
  perform 1 from public.samples where id = p_sample_id for update;
  delete from public.votes       where sample_id = p_sample_id;
  delete from public.assignments where sample_id = p_sample_id;
  update public.samples
     set vote_count = 0, final_label = null, final_by = null, final_at = null
   where id = p_sample_id;
end;
$$;

-- ---------------------------------------------------------------------
-- Yetkiler: fonksiyonları sadece service_role çağırabilsin.
-- (Postgres varsayılan olarak yeni fonksiyonlara PUBLIC'e EXECUTE verir;
--  Supabase'de bu, anon anahtarıyla /rest/v1/rpc/... çağrılabilir demektir.)
-- ---------------------------------------------------------------------
do $$
declare
  fn text;
begin
  foreach fn in array array[
    'public._refresh_vote_count(bigint)',
    'public.claim_samples(text, integer, integer, integer)',
    'public.cast_vote(bigint, text, text)',
    'public.undo_last_vote(text)',
    'public.release_assignments(text)',
    'public.progress(text, integer)',
    'public.reviewer_stats()',
    'public.sample_results(integer, text)',
    'public.status_counts(integer)',
    'public.set_final_label(bigint, text, text)',
    'public.reset_sample(bigint)'
  ] loop
    execute format('revoke all on function %s from public', fn);
    if exists (select 1 from pg_roles where rolname = 'anon') then
      execute format('revoke all on function %s from anon, authenticated', fn);
    end if;
    if exists (select 1 from pg_roles where rolname = 'service_role') then
      execute format('grant execute on function %s to service_role', fn);
    end if;
  end loop;

  -- Tablolar: anon/authenticated'ın tablo yetkilerini de kaldır (RLS'e ek önlem)
  if exists (select 1 from pg_roles where rolname = 'anon') then
    revoke all on public.samples, public.votes, public.assignments from anon, authenticated;
  end if;
  if exists (select 1 from pg_roles where rolname = 'service_role') then
    grant all on public.samples, public.votes, public.assignments to service_role;
  end if;
end;
$$;

-- ---------------------------------------------------------------------
-- datasets: yüklenen her veri setinin kaydı (sıralama geçmişi).
-- ended_at boş olan satır şu anki (canlı) settir; sıralaması votes'tan anlık hesaplanır.
-- Bir set bitince archive_current_dataset() sıralamayı ve sayıları leaderboard'a dondurur,
-- böylece veri silinip yeni set yüklendikten sonra da eski liderler görüntülenebilir.
-- ---------------------------------------------------------------------
create table if not exists public.datasets (
  id                 integer primary key,          -- 1, 2, 3 … (veri seti numarası)
  name               text not null,
  started_at         timestamptz not null default now(),
  ended_at           timestamptz,                  -- null = şu anki set
  total_samples      integer,
  completed_samples  integer,
  total_votes        integer,
  leaderboard        jsonb                         -- [{reviewer,total,good,bad,unsure,last_vote}]
);
create unique index if not exists datasets_one_current on public.datasets ((true)) where ended_at is null;
alter table public.datasets enable row level security;

-- Şu anki seti dondurur (sıralama + sayılar) ve kapatır. Veriyi SİLMEZ; wipe_dataset.py silmeden önce çağırır.
create or replace function public.archive_current_dataset(p_required integer default 2)
returns integer
language plpgsql
set search_path = ''
as $$
declare
  v_id integer;
begin
  select id into v_id from public.datasets where ended_at is null for update;
  if v_id is null then
    return null;
  end if;
  update public.datasets d set
    ended_at          = now(),
    total_samples     = (select count(*) from public.samples),
    completed_samples = (select count(*) from public.samples where final_label is not null or vote_count >= p_required),
    total_votes       = (select count(*) from public.votes),
    leaderboard       = coalesce((select jsonb_agg(to_jsonb(r) order by r.total desc, r.reviewer)
                                    from public.reviewer_stats() r), '[]'::jsonb)
  where d.id = v_id;
  return v_id;
end;
$$;

do $$
begin
  revoke all on function public.archive_current_dataset(integer) from public;
  if exists (select 1 from pg_roles where rolname = 'anon') then
    revoke all on function public.archive_current_dataset(integer) from anon, authenticated;
    revoke all on public.datasets from anon, authenticated;
  end if;
  if exists (select 1 from pg_roles where rolname = 'service_role') then
    grant execute on function public.archive_current_dataset(integer) to service_role;
    grant all on public.datasets to service_role;
  end if;
end;
$$;

-- ---------------------------------------------------------------------
-- Karar yetkilileri: bu listedeki kişilerin oyu başka bir oyla çeliştiğinde örnek anlaşmazlığa
-- düşmez; yetkilinin oyu admin kararı olarak yazılır (final_by = 'oy:<isim>'). Oylar uyuşuyorsa
-- normal "agreed" kalır. Yetkili oyunu geri alır/değiştirirse karar da güncellenir.
-- Admin sayfasından verilen kararlar (final_by = 'admin') hiçbir zaman ezilmez.
-- ---------------------------------------------------------------------
create table if not exists public.authority_reviewers (
  reviewer text primary key        -- küçük harfle karşılaştırılır
);
alter table public.authority_reviewers enable row level security;

-- Giriş: bu isimlerle oturum açmak ekip şifresine ek olarak yetkili şifresi ister.
-- Karşılaştırma trigger'dakiyle birebir aynı olmalı (lower = lower), yoksa büyük/küçük harf
-- oynanarak yetkili ismiyle şifresiz girilebilir.
create or replace function public.is_authority_reviewer(p_name text)
returns boolean
language sql
stable
set search_path = ''
as $$
  select exists (select 1 from public.authority_reviewers a where lower(a.reviewer) = lower(p_name));
$$;

create or replace function public._apply_authority_vote(p_sample_id bigint)
returns void
language plpgsql
set search_path = ''
as $$
declare
  v_label text;
  v_by    text;
begin
  select v.label, 'oy:' || v.reviewer into v_label, v_by
    from public.votes v
    join public.authority_reviewers a on lower(a.reviewer) = lower(v.reviewer)
   where v.sample_id = p_sample_id
   order by v.updated_at desc
   limit 1;
  if v_label is not null and exists (
       select 1 from public.votes where sample_id = p_sample_id and label <> v_label) then
    update public.samples
       set final_label = v_label, final_by = v_by, final_at = now()
     where id = p_sample_id
       and (final_label is null or final_by like 'oy:%')
       and (final_label is distinct from v_label or final_by is distinct from v_by);
  else
    update public.samples
       set final_label = null, final_by = null, final_at = null
     where id = p_sample_id and final_by like 'oy:%';
  end if;
end;
$$;

create or replace function public._votes_authority_trg()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  perform public._apply_authority_vote(coalesce(new.sample_id, old.sample_id));
  return null;
end;
$$;

drop trigger if exists votes_authority on public.votes;
create trigger votes_authority
  after insert or update or delete on public.votes
  for each row execute function public._votes_authority_trg();

do $$
begin
  revoke all on function public._apply_authority_vote(bigint) from public;
  revoke all on function public._votes_authority_trg() from public;
  revoke all on function public.is_authority_reviewer(text) from public;
  if exists (select 1 from pg_roles where rolname = 'anon') then
    revoke all on function public._apply_authority_vote(bigint) from anon, authenticated;
    revoke all on function public._votes_authority_trg() from anon, authenticated;
    revoke all on function public.is_authority_reviewer(text) from anon, authenticated;
    revoke all on public.authority_reviewers from anon, authenticated;
  end if;
  if exists (select 1 from pg_roles where rolname = 'service_role') then
    grant all on public.authority_reviewers to service_role;
    grant execute on function public._apply_authority_vote(bigint) to service_role;
    grant execute on function public.is_authority_reviewer(text) to service_role;
  end if;
end;
$$;

-- ---------------------------------------------------------------------
-- Giriş denemesi sınırı: yanlış şifre denemeleri "<kapsam>:<ip>" anahtarıyla kaydedilir
-- (kapsam: team / authority / admin). Son 15 dakikada 10 hatalı deneme olan anahtar
-- engellenir. Sunucusuz ortamda örnekler arası ortak sayaç gerektiği için veritabanında.
-- ---------------------------------------------------------------------
create table if not exists public.login_failures (
  id   bigint generated always as identity primary key,
  key  text not null,
  at   timestamptz not null default now()
);
create index if not exists login_failures_key_at_idx on public.login_failures (key, at);
alter table public.login_failures enable row level security;

create or replace function public.login_blocked(
  p_key            text,
  p_max            integer default 10,
  p_window_seconds integer default 900
)
returns boolean
language sql
stable
set search_path = ''
as $$
  select count(*) >= p_max
    from public.login_failures f
   where f.key = p_key
     and f.at > now() - make_interval(secs => p_window_seconds);
$$;

-- Hatalı denemeyi kaydet; 1 günden eski kayıtları temizle (tablo hep küçük kalır).
create or replace function public.record_login_failure(p_key text)
returns void
language sql
set search_path = ''
as $$
  insert into public.login_failures (key) values (p_key);
  delete from public.login_failures f where f.at < now() - interval '1 day';
$$;

do $$
declare
  fn text;
begin
  foreach fn in array array[
    'public.login_blocked(text, integer, integer)',
    'public.record_login_failure(text)'
  ] loop
    execute format('revoke all on function %s from public', fn);
    if exists (select 1 from pg_roles where rolname = 'anon') then
      execute format('revoke all on function %s from anon, authenticated', fn);
    end if;
    if exists (select 1 from pg_roles where rolname = 'service_role') then
      execute format('grant execute on function %s to service_role', fn);
    end if;
  end loop;

  if exists (select 1 from pg_roles where rolname = 'anon') then
    revoke all on public.login_failures from anon, authenticated;
  end if;
  if exists (select 1 from pg_roles where rolname = 'service_role') then
    grant all on public.login_failures to service_role;
  end if;
end;
$$;

-- ---------------------------------------------------------------------
-- Storage: private bucket (sadece Supabase'de; düz Postgres'te atlanır)
-- ---------------------------------------------------------------------
do $$
begin
  if exists (select 1 from pg_namespace where nspname = 'storage') then
    insert into storage.buckets (id, name, public)
    values ('dataset', 'dataset', false)
    on conflict (id) do update set public = false;
  end if;
end;
$$;
