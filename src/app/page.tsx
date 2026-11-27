import { redirect } from "next/navigation";
import { currentReviewer } from "@/lib/auth";
import { Reviewer } from "@/components/Reviewer";

export default async function Home() {
  const name = await currentReviewer();
  if (!name) redirect("/login");
  return <Reviewer name={name} />;
}
