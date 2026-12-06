import { mockTotalUsers } from "@/lib/mock";
import LandingPage from "@/pages-x/landingpage";

export default function Home() {
  return <LandingPage totalUsers={mockTotalUsers} />;
}
