import { ResetPasswordScreen } from "../reset-password";

export default async function ResetPasswordPage({
  searchParams,
}: {
  searchParams: Promise<{ token?: string; oobCode?: string; error?: string }>;
}) {
  const { token, oobCode, error } = await searchParams;
  return <ResetPasswordScreen token={oobCode ?? token ?? null} tokenError={error ?? null} />;
}
