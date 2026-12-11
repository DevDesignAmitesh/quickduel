import { Suspense } from "react";
import LandingPage from "@/pages-x/landingpage";

export default function Home() {
  // LandingPage reads ?redirect= (useSearchParams needs a Suspense boundary).
  return (
    <Suspense>
      <LandingPage />
    </Suspense>
  );
}
