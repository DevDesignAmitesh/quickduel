import { redirect } from "next/navigation";

/** Player search moved to the friends page. */
export default function SearchMathletes() {
  redirect("/friends");
}
