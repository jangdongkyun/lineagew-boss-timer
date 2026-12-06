import { supabase } from "./supabase-config.js";
import { getProfile } from "./supabase-data.js";

function authError(error) {
  const message = String(error?.message || "");
  if (/invalid login credentials/i.test(message)) return new Error("이메일 또는 비밀번호를 확인해 주세요.");
  if (/email not confirmed/i.test(message)) return new Error("이메일 인증이 완료되지 않았습니다.");
  return error instanceof Error ? error : new Error(message || "인증 처리에 실패했습니다.");
}

export async function supabaseSignIn(email, password) {
  const normalizedEmail = String(email || "").trim();
  if (!normalizedEmail || !password) throw new Error("이메일과 비밀번호를 입력해 주세요.");
  const { data, error } = await supabase.auth.signInWithPassword({
    email: normalizedEmail,
    password
  });
  if (error) throw authError(error);
  try {
    const profile = await getProfile(data.user.id);
    if (profile.role !== "admin") {
      await supabase.auth.signOut();
      throw new Error("관리자 계정만 로그인할 수 있습니다.");
    }
    if (profile.account_status !== "active") {
      await supabase.auth.signOut();
      throw new Error("이용할 수 없는 계정입니다.");
    }
    return { user: data.user, profile };
  } catch (error) {
    const { data: current } = await supabase.auth.getSession();
    if (current.session?.user?.id === data.user.id) await supabase.auth.signOut();
    throw error;
  }
}

export async function supabaseSignOut() {
  const { error } = await supabase.auth.signOut();
  if (error) throw authError(error);
}

export function watchSupabaseAuth(callback, onError = console.error) {
  let active = true;
  let lastUid = null;
  const deliver = async session => {
    if (!active) return;
    const authUser = session?.user || null;
    if (!authUser) {
      lastUid = null;
      callback({ user: null, profile: null });
      return;
    }
    if (lastUid === authUser.id) return;
    lastUid = authUser.id;
    try {
      const profile = await getProfile(authUser.id);
      if (!active) return;
      if (profile.role !== "admin" || profile.account_status !== "active") {
        await supabase.auth.signOut();
        callback({ user: null, profile: null });
        return;
      }
      callback({ user: authUser, profile });
    } catch (error) {
      if (!active) return;
      onError(error);
      callback({ user: null, profile: null, error });
    }
  };

  const { data } = supabase.auth.onAuthStateChange((_event, session) => {
    // Defer database work out of the auth callback to avoid holding the auth lock.
    Promise.resolve().then(() => deliver(session)).catch(onError);
  });
  supabase.auth.getSession()
    .then(({ data: sessionData, error }) => {
      if (error) throw error;
      return deliver(sessionData.session);
    })
    .catch(onError);

  return () => {
    active = false;
    data.subscription.unsubscribe();
  };
}

export async function supabaseChangePassword(newPassword) {
  if (String(newPassword || "").length < 6) throw new Error("비밀번호는 6자 이상 입력해 주세요.");
  const { data } = await supabase.auth.getSession();
  if (!data.session?.user) throw new Error("로그인이 필요합니다.");
  const { error } = await supabase.auth.updateUser({ password: newPassword });
  if (error) throw authError(error);
}
