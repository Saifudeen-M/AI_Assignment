import { redirect } from "next/navigation";

// The workspace checks the session itself and sends signed-out users to /login.
export default function Home() {
  redirect("/app");
}
