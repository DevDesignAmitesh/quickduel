import GameResultPage from "@/pages-x/gameresultpage";

export default async function result({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  return <GameResultPage id={id} />;
}
