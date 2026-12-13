import ProfilePage from "@/pages-x/profilepage";

// The page itself has no server data (the profile is fetched and cached on the client),
// so each username's shell is built on first visit and then served static. That lets
// links prefetch it and navigation happens without waiting on the server.
export const generateStaticParams = async (): Promise<{ username: string }[]> => [];

export default async function profile({ params }: { params: Promise<{ username: string }> }) {
  const username = decodeURIComponent((await params).username);
  return <ProfilePage username={username} />;
}
