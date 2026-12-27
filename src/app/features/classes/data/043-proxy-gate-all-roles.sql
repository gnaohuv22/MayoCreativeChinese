-- ==============================================================================
-- 043 — MỌI REQUEST TRÌNH DUYỆT PHẢI ĐI QUA PROXY, GIỚI HẠN ĐĂNG NHẬP THEO SỐ ĐIỆN THOẠI
-- ==============================================================================
-- Trước đây check_rest_proxy (015, 026) chỉ đòi x-mcc-proxy với anon: ai có một tài khoản bất kỳ gọi thẳng
-- supabase.co được, bỏ qua Vercel Firewall + Turnstile và tự đặt x-mcc-client-ip để lách giới hạn theo IP.
--   check_rest_proxy    — đòi bí mật proxy với mọi vai trò, trừ service_role
--   register_guest      — mức chung 100 → 1000 lần / giờ (100 lần giả là chặn được mọi người đăng ký);
--                         vẫn giữ 10 lần / IP / giờ và Turnstile
--   learner_login_email — thêm 30 lần sai / số điện thoại / giờ, bên cạnh 20 lần sai / IP / 15 phút
-- Không cần đổi giao diện. Chạy được nhiều lần.

alter table private.login_failures add column if not exists phone text;
create index if not exists idx_login_failures_phone on private.login_failures (phone, created_at);

-- ------------------------------------------------------------------------------
-- Cổng chặn trước mỗi request (phần giới hạn thiết bị giữ nguyên như 026)
-- ------------------------------------------------------------------------------
create or replace function public.check_rest_proxy()
returns void
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_role text := coalesce(current_setting('request.jwt.claims', true)::json ->> 'role', 'anon');
  v_secret text;
  v_device text;
  v_path text;
begin
  -- Máy chủ (api/exam-grading.mjs) gọi thẳng bằng khoá service_role, không qua proxy
  if v_role = 'service_role' then
    return;
  end if;

  -- Mọi request từ trình duyệt, kể cả đã đăng nhập, phải đi qua proxy
  select value into v_secret from private.settings where key = 'proxy_secret';
  if v_secret is not null
     and coalesce(current_setting('request.headers', true)::json ->> 'x-mcc-proxy', '') <> v_secret then
    raise insufficient_privilege using message = 'Direct API access is not allowed';
  end if;
  if v_role = 'anon' then
    return;
  end if;

  -- Đã đăng nhập: chỉ giới hạn học viên (nhân sự, tài khoản Google chưa có hồ sơ thì bỏ qua)
  if exists (select 1 from public.staff_profiles where user_id = auth.uid())
     or not exists (select 1 from public.student_profiles where user_id = auth.uid() and status = 'active') then
    return;
  end if;

  v_device := public.request_device();
  if v_device is null and not exists (select 1 from private.settings where key = 'device_limit_strict' and value = 'on') then
    return;
  end if;

  -- Các RPC để đăng ký / xem / gỡ thiết bị và nạp ngữ cảnh đăng nhập luôn được gọi
  v_path := coalesce(current_setting('request.path', true), '');
  if v_path in ('/rpc/register_device', '/rpc/my_devices', '/rpc/remove_my_device',
                '/rpc/my_student_context', '/rpc/my_staff_context', '/rpc/log_self_event') then
    return;
  end if;

  if not exists (
    select 1 from public.learner_devices d
    where d.user_id = auth.uid() and d.device_id = v_device and d.session_id = public.request_session()
  ) then
    raise exception 'device_not_registered' using errcode = 'PT403', hint = 'Thiết bị chưa được đăng ký cho tài khoản này';
  end if;
end;
$$;

-- ------------------------------------------------------------------------------
-- Khách tự đăng ký (như 022, đổi mức chung)
-- ------------------------------------------------------------------------------
create or replace function public.register_guest(p_email text, p_phone text, p_password text, p_full_name text, p_consent boolean)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_email text := normalize_email(p_email);
  v_phone text := normalize_vn_phone(p_phone);
  v_name text := trim(coalesce(p_full_name, ''));
  v_ip text := coalesce(nullif(current_setting('request.headers', true)::json ->> 'x-mcc-client-ip', ''), 'unknown');
  v_id uuid;
begin
  if v_email is null then
    return jsonb_build_object('ok', false, 'error', 'invalid_email');
  end if;
  if v_phone is null then
    return jsonb_build_object('ok', false, 'error', 'invalid_phone');
  end if;
  if v_name = '' or length(v_name) > 100 then
    return jsonb_build_object('ok', false, 'error', 'missing_name');
  end if;
  if not student_password_ok(coalesce(p_password, '')) then
    return jsonb_build_object('ok', false, 'error', 'weak_password');
  end if;
  if not coalesce(p_consent, false) then
    return jsonb_build_object('ok', false, 'error', 'no_consent');
  end if;

  delete from private.guest_signups where created_at < now() - interval '1 day';
  if (select count(*) from private.guest_signups where ip = v_ip and created_at > now() - interval '1 hour') >= 10
     or (select count(*) from private.guest_signups where created_at > now() - interval '1 hour') >= 1000 then
    return jsonb_build_object('ok', false, 'error', 'rate_limited');
  end if;
  -- Tính cả lần trùng, để không dò hàng loạt email / số điện thoại nào đã có tài khoản
  insert into private.guest_signups (ip) values (v_ip);

  if exists (select 1 from auth.users where lower(email) = v_email) then
    return jsonb_build_object('ok', false, 'error', 'email_taken');
  end if;
  if exists (select 1 from student_profiles where account_type = 'guest' and phone = v_phone)
     or exists (select 1 from student_profiles where username = v_phone) then
    return jsonb_build_object('ok', false, 'error', 'phone_taken');
  end if;

  insert into auth.users (
    instance_id, id, aud, role, email, encrypted_password, email_confirmed_at,
    raw_app_meta_data, raw_user_meta_data, created_at, updated_at,
    confirmation_token, recovery_token, email_change_token_new, email_change
  ) values (
    '00000000-0000-0000-0000-000000000000', gen_random_uuid(), 'authenticated', 'authenticated', v_email,
    extensions.crypt(p_password, extensions.gen_salt('bf', 10)), null,
    '{"provider":"email","providers":["email"]}'::jsonb, jsonb_build_object('full_name', v_name), now(), now(),
    '', '', '', ''
  )
  returning id into v_id;

  insert into auth.identities (id, user_id, provider_id, identity_data, provider, last_sign_in_at, created_at, updated_at)
  values (gen_random_uuid(), v_id, v_id::text,
          jsonb_build_object('sub', v_id::text, 'email', v_email, 'email_verified', false),
          'email', null, now(), now());

  insert into student_profiles (user_id, username, full_name, phone, email, account_type, must_change_password, consented_at)
  values (v_id, v_phone, v_name, v_phone, v_email, 'guest', false, now());

  return jsonb_build_object('ok', true, 'email', v_email);
exception when unique_violation then
  return jsonb_build_object('ok', false, 'error', 'phone_taken');
end;
$$;

-- ------------------------------------------------------------------------------
-- Đăng nhập bằng số điện thoại (như 022, thêm giới hạn theo số)
-- ------------------------------------------------------------------------------
-- Số lạ cũng bị đếm như số có tài khoản, nên không dò được số nào đã đăng ký.
create or replace function public.learner_login_email(p_phone text, p_password text)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_phone text := normalize_vn_phone(p_phone);
  v_ip text := coalesce(nullif(current_setting('request.headers', true)::json ->> 'x-mcc-client-ip', ''), 'unknown');
  v_email text;
begin
  delete from private.login_failures where created_at < now() - interval '1 day';
  if (select count(*) from private.login_failures where ip = v_ip and created_at > now() - interval '15 minutes') >= 20
     or (select count(*) from private.login_failures where phone = v_phone and created_at > now() - interval '1 hour') >= 30 then
    return jsonb_build_object('error', 'rate_limited');
  end if;

  -- Tên đăng nhập của khách là số điện thoại (giữ nguyên khi được chuyển vào lớp)
  select u.email into v_email
  from student_profiles sp join auth.users u on u.id = sp.user_id
  where v_phone is not null and sp.username = v_phone
    and u.encrypted_password = extensions.crypt(coalesce(p_password, ''), u.encrypted_password);

  if v_email is null then
    insert into private.login_failures (ip, phone) values (v_ip, v_phone);
    return jsonb_build_object('error', 'invalid');
  end if;
  return jsonb_build_object('email', v_email);
end;
$$;
