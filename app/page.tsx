import { IntroSplash } from "@/components/IntroSplash";
import { INTRO_BOOT_SCRIPT } from "@/components/introBoot";
import { SabhaApp } from "@/components/SabhaApp";

export default function HomePage() {
  return (
    <>
      <script id="intro-boot" dangerouslySetInnerHTML={{ __html: INTRO_BOOT_SCRIPT }} />
      <noscript dangerouslySetInnerHTML={{ __html: "<style>.intro-splash{display:none !important}</style>" }} />
      <IntroSplash />
      <SabhaApp />
    </>
  );
}
