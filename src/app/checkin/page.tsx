import { redirect } from "next/navigation";

/** The desk landing page was removed: volunteers go straight to registration. */
export default function CheckinRedirect() {
  redirect("/register");
}
