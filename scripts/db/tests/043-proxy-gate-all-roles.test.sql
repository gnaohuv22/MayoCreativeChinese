-- Kiểm tra migration 043 — chạy SAU file migration trong cùng transaction rồi rollback (xem CLAUDE.md):
--   node scripts/db/run-sql.mjs --dry-run src/app/features/classes/data/043-proxy-gate-all-roles.sql scripts/db/tests/043-proxy-gate-all-roles.test.sql

create or replace function pg_temp.act_as(p_role text, p_user uuid, p_ip text, p_secret text, p_path text default '/rpc/x')
returns void
language sql
as $$
  select set_config('request.jwt.claims', json_build_object('role', p_role, 'sub', p_user)::text, true),
         set_config('request.headers', json_build_object('x-mcc-client-ip', p_ip, 'x-mcc-proxy', p_secret)::text, true),
         set_config('request.path', p_path, true);
$$;

-- 'ok' hoặc thông báo lỗi của cổng chặn
create or replace function pg_temp.gate()
returns text
language plpgsql
as $$
begin
  perform public.check_rest_proxy();
  return 'ok';
exception when others then
  return sqlerrm;
end;
$$;

do $$
declare
  c_denied constant text := 'Direct API access is not allowed';
  v_secret text;
  v_user uuid;
  v_res jsonb;
begin
  select value into v_secret from private.settings where key = 'proxy_secret';
  assert v_secret is not null, 'thiếu proxy_secret';

  -- Cổng chặn: thiếu / sai bí mật
  perform pg_temp.act_as('anon', null, '203.0.113.43', null);
  assert pg_temp.gate() = c_denied, 'anon gọi thẳng phải bị chặn';
  perform pg_temp.act_as('authenticated', gen_random_uuid(), '203.0.113.43', null);
  assert pg_temp.gate() = c_denied, 'tài khoản chưa có hồ sơ gọi thẳng phải bị chặn';
  perform pg_temp.act_as('authenticated', gen_random_uuid(), '203.0.113.43', 'sai');
  assert pg_temp.gate() = c_denied, 'sai bí mật phải bị chặn';
  select user_id into v_user from public.staff_profiles limit 1;
  perform pg_temp.act_as('authenticated', v_user, '203.0.113.43', null);
  assert pg_temp.gate() = c_denied, 'nhân sự gọi thẳng phải bị chặn';

  -- Cổng chặn: qua proxy
  perform pg_temp.act_as('anon', null, '203.0.113.43', v_secret);
  assert pg_temp.gate() = 'ok', 'anon qua proxy';
  perform pg_temp.act_as('authenticated', gen_random_uuid(), '203.0.113.43', v_secret);
  assert pg_temp.gate() = 'ok', 'tài khoản chưa có hồ sơ qua proxy';
  perform pg_temp.act_as('authenticated', v_user, '203.0.113.43', v_secret);
  assert pg_temp.gate() = 'ok', 'nhân sự qua proxy';
  perform pg_temp.act_as('service_role', null, null, null);
  assert pg_temp.gate() = 'ok', 'service_role gọi thẳng (chấm bài AI)';

  -- Đăng ký: 100 lần thử từ các IP khác không chặn được người thật
  insert into private.guest_signups (ip) select '198.18.0.' || g from generate_series(1, 100) g;
  perform pg_temp.act_as('anon', null, '203.0.113.43', v_secret);
  v_res := public.register_guest('k043@example.com', '0399000431', 'abc12345', 'Khách 043', true);
  assert (v_res ->> 'ok')::boolean, 'đăng ký phải thành công: ' || v_res::text;
  insert into private.guest_signups (ip) select '203.0.113.43' from generate_series(1, 9);
  assert public.register_guest('k043b@example.com', '0399000432', 'abc12345', 'A', true) ->> 'error' = 'rate_limited', '10 lần / IP / giờ';
  perform pg_temp.act_as('anon', null, '203.0.113.44', v_secret);
  insert into private.guest_signups (ip) select '198.18.1.1' from generate_series(1, 1000);
  assert public.register_guest('k043b@example.com', '0399000432', 'abc12345', 'A', true) ->> 'error' = 'rate_limited', '1000 lần / giờ toàn hệ thống';

  -- Học viên: phần giới hạn thiết bị của 026 vẫn chạy sau khi qua proxy
  select user_id into v_user from public.student_profiles where username = '0399000431';
  perform pg_temp.act_as('authenticated', v_user, '203.0.113.43', v_secret, '/rpc/my_student_context');
  assert pg_temp.gate() = 'ok', 'nạp ngữ cảnh luôn được gọi';
  perform pg_temp.act_as('authenticated', v_user, '203.0.113.43', null, '/rpc/my_student_context');
  assert pg_temp.gate() = c_denied, 'học viên gọi thẳng phải bị chặn';
  if exists (select 1 from private.settings where key = 'device_limit_strict' and value = 'on') then
    perform pg_temp.act_as('authenticated', v_user, '203.0.113.43', v_secret, '/exams');
    assert pg_temp.gate() = 'device_not_registered', 'thiết bị chưa đăng ký';
  end if;

  -- Đăng nhập: giới hạn theo số điện thoại dù mỗi lần một IP
  perform pg_temp.act_as('anon', null, '203.0.113.50', v_secret);
  assert public.learner_login_email('0399000431', 'sai12345') ->> 'error' = 'invalid', 'sai mật khẩu';
  assert exists (select 1 from private.login_failures where ip = '203.0.113.50' and phone = '0399000431'), 'phải ghi số điện thoại';
  insert into private.login_failures (ip, phone) select '198.18.2.' || g, '0399000431' from generate_series(1, 28) g;
  assert public.learner_login_email('0399000431', 'abc12345') ->> 'email' = 'k043@example.com', '29 lần sai vẫn đăng nhập được';
  insert into private.login_failures (ip, phone) values ('198.18.2.99', '0399000431');
  assert public.learner_login_email('+84 399 000 431', 'abc12345') ->> 'error' = 'rate_limited', 'chặn sau 30 lần sai / số';
  assert public.learner_login_email('0399000439', 'abc12345') ->> 'error' = 'invalid', 'số khác không bị ảnh hưởng';

  -- Giới hạn theo IP giữ nguyên
  insert into private.login_failures (ip) select '203.0.113.60' from generate_series(1, 20);
  perform pg_temp.act_as('anon', null, '203.0.113.60', v_secret);
  assert public.learner_login_email('0399000439', 'abc12345') ->> 'error' = 'rate_limited', '20 lần sai / IP / 15 phút';

  raise notice 'TẤT CẢ ĐẠT';
end $$;

select 'TẤT CẢ ĐẠT' as ket_qua;
