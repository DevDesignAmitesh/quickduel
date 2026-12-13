import { Suspense } from "react";
import { LoadingScreen } from "@/components/loadingScreen";
import LandingPage from "@/pages-x/landingpage";

export default function Home() {
  // LandingPage reads ?redirect= (useSearchParams needs a Suspense boundary).
  return (
    <Suspense fallback={<LoadingScreen />}>
      <LandingPage />
    </Suspense>
  );
}
