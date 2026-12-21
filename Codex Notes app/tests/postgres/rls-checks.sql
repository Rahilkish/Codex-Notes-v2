\set H '11111111-1111-1111-1111-111111111111'
\set O '22222222-2222-2222-2222-222222222222'
\echo == as Harshita: insert, then older update must be ignored, newer accepted
set role authenticated; select set_config('request.jwt.sub', :'H', false);
insert into records(id,kind,data,updated_at) values ('t1','task','{"title":"v1"}','2026-01-02T00:00:00Z') on conflict (user_id,id) do update set data=excluded.data, updated_at=excluded.updated_at, kind=excluded.kind, deleted=excluded.deleted, created_at=excluded.created_at, user_id=excluded.user_id;
insert into records(id,kind,data,updated_at) values ('t1','task','{"title":"STALE"}','2026-01-01T00:00:00Z') on conflict (user_id,id) do update set data=excluded.data, updated_at=excluded.updated_at, kind=excluded.kind, deleted=excluded.deleted, created_at=excluded.created_at, user_id=excluded.user_id returning id;
select data->>'title' as title_after_stale from records where id='t1';
insert into records(id,kind,data,updated_at) values ('t1','task','{"title":"v2"}','2026-01-03T00:00:00Z') on conflict (user_id,id) do update set data=excluded.data, updated_at=excluded.updated_at, kind=excluded.kind, deleted=excluded.deleted, created_at=excluded.created_at, user_id=excluded.user_id;
select data->>'title' as title_after_newer from records where id='t1';
\echo == forging another user's user_id must fail
insert into records(user_id,id,kind,data) values (:'O','evil','task','{}');
\echo == hard delete must affect 0 rows (no delete policy)
delete from records where id='t1';
select count(*) as still_there from records;
\echo == invalid kind rejected
insert into records(id,kind) values ('x','bogus');
\echo == as Other user: sees nothing, cannot update Harshita's row
select set_config('request.jwt.sub', :'O', false);
select count(*) as other_sees from records;
update records set data='{"title":"hacked"}', updated_at=now() where id='t1';
insert into records(id,kind,data,updated_at) values ('t1','task','{"title":"mine"}',now());
select count(*) as other_rows from records;
\echo == as anon: no access
reset role; set role anon; select count(*) from records;
\echo == storage policies
reset role; insert into storage.objects(bucket_id,name) values ('attachments', :'H'||'/a1'), ('attachments', :'O'||'/b1');
set role authenticated; select set_config('request.jwt.sub', :'H', false);
select name like :'H'||'%' as mine_only, count(*) from storage.objects group by 1;
insert into storage.objects(bucket_id,name) values ('attachments', :'O'||'/stolen');
