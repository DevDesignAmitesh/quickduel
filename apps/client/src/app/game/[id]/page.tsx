import LiveGamePage from "@/pages-x/livegamepage";

export default async function game({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  return <LiveGamePage id={id} />;
}
