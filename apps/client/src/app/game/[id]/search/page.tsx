import OnlineSearchPage from "@/pages-x/onlinesearchpage";

export default async function onlineSearch({
  searchParams,
}: {
  searchParams: Promise<{ mode?: string }>;
}) {
  const { mode } = await searchParams;
  return <OnlineSearchPage mode={mode ?? "SPRINT_DUEL"} />;
}
