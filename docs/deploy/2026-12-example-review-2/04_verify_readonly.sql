select relrowsecurity as rls,
  has_table_privilege('anon','public.expression_usage_profiles','select') as anon_select,
  has_table_privilege('authenticated','public.expression_usage_profiles','select') as auth_select,
  has_table_privilege('authenticated','public.expression_usage_profiles','insert') as auth_insert
from pg_class where oid='public.expression_usage_profiles'::regclass;
