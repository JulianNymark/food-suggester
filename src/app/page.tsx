import { redirect } from "next/navigation";
import { getUser } from "@/lib/auth";

export default async function Home() {
  const me = await getUser();
  if (!me) redirect("/login");
  return (
    <div>
      <section className="card">
        <h1>Food Suggester</h1>
        <p className="muted">
          An LLM dietitian agent. Tell it what you ate, it tracks your nutrients,
          fetches missing data online, and suggests meals that cover your gaps.
        </p>
      </section>

      <section className="card" style={{ marginTop: "1rem" }}>
        <h2>Chat</h2>
        <p className="muted">Chat UI lands in milestone 5.</p>
      </section>

      <section className="card" style={{ marginTop: "1rem" }}>
        <h2>Today&apos;s nutrition</h2>
        <p className="muted">Daily summary + progress bars land in milestone 4.</p>
      </section>
    </div>
  );
}
