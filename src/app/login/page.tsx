import { redirect } from "next/navigation";
import { currentReviewer } from "@/lib/auth";
import { LoginForm } from "@/components/LoginForm";

export default async function LoginPage() {
  if (await currentReviewer()) redirect("/");
  return <LoginForm />;
}
