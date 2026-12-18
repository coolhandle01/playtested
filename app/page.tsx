import { blueskyLogoPath } from "./components/SocialLinks";

import GameCatalogue from "./components/GameCatalogue";
import { connection } from "next/server";
import SiteHeader from "./components/SiteHeader";
import Link from "next/link";
import {serializeJsonLd,websiteStructuredData,publicMetadata} from "../lib/seo";
import { homepageCatalogueSeed } from "@/lib/homepage-catalogue";
export const metadata=publicMetadata(
  "Playtested | Indie games. Better feedback.",
  "Discover games worth playing. Help indie developers make them better.",
  "/",
);
export const instant = false;


export default async function Home({ searchParams }: { searchParams: Promise<{ ref?: string | string[] }> }) {
  await connection();
  const [{ ref }, initialCatalogue] = await Promise.all([searchParams, homepageCatalogueSeed()]);
  const referralSlug = typeof ref === "string" && /^[a-z0-9][a-z0-9_-]{0,63}$/i.test(ref) ? ref.toLowerCase() : null;
  const testerSignupHref = referralSlug
    ? `/login?mode=signup&role=tester&next=%2Ftester&ref=${encodeURIComponent(referralSlug)}`
    : "/login?mode=signup&role=tester&next=/tester";

  return (
    <main className="site-atmosphere-page min-h-screen text-zinc-100">
      <SiteHeader />
      <script type="application/ld+json" dangerouslySetInnerHTML={{__html:serializeJsonLd(websiteStructuredData())}}/>

      <section className="mx-auto max-w-7xl px-6 pb-8 pt-8 md:pb-10 md:pt-10">
        <div className="grid gap-8 xl:grid-cols-[minmax(0,11fr)_minmax(0,9fr)] xl:items-start xl:gap-10">
          <div className="min-w-0 max-w-3xl">
          <div className="mb-3 inline-flex items-center gap-2 rounded-full border border-[#77f29b]/20 bg-[#77f29b]/[0.06] px-3 py-1.5 text-xs tracking-wide text-[#77f29b]">
            <span className="h-2 w-2 rounded-full bg-[#77f29b]" />
            BUILT AROUND PLAYER OPINION
          </div>

          <h1 className="font-[family-name:var(--font-display)] text-4xl font-bold leading-[1.05] tracking-tight sm:text-6xl">
            FIND THE GEMS.
            <br />
            <span className="text-[#77f29b]">SKIP THE SLOP.</span>
          </h1>

          <p className="mt-3 max-w-xl text-sm leading-6 text-zinc-400 md:text-base">
            Discover games through player feedback. Developers gather structured,
            build-specific feedback, and players find games recruiting testers.
            Explore the catalogue without an account; sign in to take part in a playtest.
          </p>

          <div className="mt-7 grid gap-4 sm:grid-cols-2">
            <section aria-labelledby="home-developers" className="flex flex-col rounded-xl border border-[#77f29b]/20 bg-[#0d110f] p-5">
              <h2 id="home-developers" className="text-lg font-semibold text-white">Making a game?</h2>
              <p className="mt-2 text-sm leading-6 text-zinc-400">Need playtesters for your Steam, browser, Roblox or mobile game? Submit a playable build, tell testers what to focus on, and receive structured feedback on gameplay, performance and bugs.</p>
              <Link href="/submit" className="mt-5 rounded-lg bg-[#77f29b] px-4 py-3 text-center text-sm font-semibold text-[#09100b] transition hover:bg-[#9af8b4] focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-[#77f29b]">Submit a game</Link>
              <Link href="/find-playtesters" className="mt-3 text-center text-sm font-semibold text-[#77f29b] underline underline-offset-4 focus-visible:outline-2 focus-visible:outline-offset-4">Find playtesters for your indie game</Link>
              <Link href="/login?mode=signup&role=developer&next=/my-submissions" rel="nofollow" className="mt-3 text-center text-sm text-[#77f29b] underline-offset-4 hover:underline focus-visible:outline-2 focus-visible:outline-offset-4">New here? Join as a developer</Link>
            </section>
            <section aria-labelledby="home-testers" className="flex flex-col rounded-xl border border-white/10 bg-[#0d110f] p-5">
              <h2 id="home-testers" className="text-lg font-semibold text-white">Enjoy trying games?</h2>
              <p className="mt-2 text-sm leading-6 text-zinc-400">Sign in to find a game you can test, play it and tell the developer about your experience. You can also receive tips from developers for particularly useful feedback. Useful criticism matters just as much as praise.</p>
              <Link href="/tester" className="mt-5 rounded-lg border border-[#77f29b]/30 px-4 py-3 text-center text-sm font-semibold text-[#77f29b] transition hover:bg-[#77f29b]/10 focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-[#77f29b]">Find a game to test</Link>
              <Link href={testerSignupHref} rel="nofollow" className="mt-3 text-center text-sm text-[#77f29b] underline-offset-4 hover:underline focus-visible:outline-2 focus-visible:outline-offset-4">New here? Join as a tester</Link>
            </section>
          </div>
          <p className="mt-4 text-sm leading-6 text-zinc-400">You can be a developer, a tester, or both. Just looking around? <a href="#discover-games" className="text-[#77f29b] underline underline-offset-4 focus-visible:outline-2">Browse the games below</a>.</p>
          </div>
          <aside aria-labelledby="home-testimonials" className="min-w-0 max-w-3xl rounded-2xl border border-[#77f29b]/25 bg-[#0e1510] p-6 sm:p-8 xl:mt-10 xl:max-w-none">
            <h2 id="home-testimonials" className="text-xs font-bold uppercase tracking-widest text-[#77f29b]">What developers are saying</h2>
            <figure>
              <blockquote className="mt-6 border-l-2 border-[#77f29b]/70 pl-4 text-base leading-8 text-zinc-100 sm:text-lg">
                Playtested gave us three full recorded playthroughs of our demo, each with a written report. Watching strangers play showed us problems we had stopped seeing, starting with how fast players ran out of gold. For a two-person team, that was exactly the kind of feedback we needed.
              </blockquote>
              <figcaption className="mt-7 border-t border-white/10 pt-5">
                <p className="font-semibold text-white">Power Spike</p>
                <p className="mt-1 text-sm text-zinc-400">Makers of Beyond Realm</p>
                <a href="https://bsky.app/profile/powerspikestudio.bsky.social/post/3n2mbegyedt2x" target="_blank" rel="noopener noreferrer" className="mt-4 inline-flex items-center gap-1.5 rounded-full border border-[#77f29b]/25 bg-[#77f29b]/5 px-3 py-1.5 text-sm font-medium text-[#77f29b] no-underline transition-colors hover:border-[#77f29b]/50 hover:bg-[#77f29b]/10 focus-visible:outline-2 focus-visible:outline-offset-2">
                  <svg aria-hidden="true" focusable="false" viewBox="0 0 24 24" className="size-3.5 shrink-0 fill-current">
                    <path d={blueskyLogoPath} />
                  </svg>
                  View original post on Bluesky
                </a>
              </figcaption>
            </figure>
            <figure className="mt-5 border-t border-white/10 pt-5">
              <blockquote className="border-l-2 border-orange-300/70 pl-4 text-base leading-8 text-zinc-100 sm:text-lg">
                …thanks to my friends and the folks over at playtested.co.uk I managed to make a lot of quality of life updates!
              </blockquote>
              <figcaption className="mt-4">
                <p className="font-semibold text-white">Left Marino</p>
                <p className="mt-1 text-sm text-zinc-400">Maker of Light Source</p>
                <a href="https://x.com/LightSourceX/status/2123799126852665792" target="_blank" rel="noopener noreferrer" className="mt-4 inline-flex items-center gap-1.5 rounded-full border border-orange-300/25 bg-orange-300/5 px-3 py-1.5 text-sm font-medium text-orange-300 no-underline transition-colors hover:border-orange-300/50 hover:bg-orange-300/10 focus-visible:outline-2 focus-visible:outline-offset-2">
                  <svg aria-hidden="true" focusable="false" viewBox="0 0 1200 1227" className="size-3.5 shrink-0 fill-white">
                    <path d="M714.163 519.284L1160.89 0H1055.03L667.137 450.887L357.328 0H0L468.492 681.821L0 1226.37H105.866L515.491 750.218L842.672 1226.37H1200L714.137 519.284H714.163ZM569.165 687.828L521.697 619.934L144.011 79.6944H306.615L611.412 515.685L658.88 583.579L1055.08 1150.3H892.476L569.165 687.854V687.828Z" />
                  </svg>
                  View original post on X
                </a>
              </figcaption>
            </figure>
          </aside>
        </div>
      </section>

      <section id="discover-games">
        <GameCatalogue initialCatalogue={initialCatalogue} />
      </section>

      <section aria-labelledby="playtesting-guides" className="mx-auto max-w-7xl px-6 py-10">
        <h2 id="playtesting-guides" className="font-[family-name:var(--font-display)] text-2xl font-bold">Learn about indie game playtesting</h2>
        <p className="mt-2 max-w-3xl text-sm leading-6 text-zinc-400">Practical guidance for developers looking for player feedback and players interested in testing indie games.</p>
        <div className="mt-4 max-w-3xl space-y-3 text-sm leading-7 text-zinc-400">
          <p>Our goal is to help players find the gems and skip the slop through clearer information and real player feedback. Playtested helps you discover indie games and playtest new releases before they reach a wider audience. Browse game listings, learn what each developer is building, and see how community playtesting can reveal strengths, confusing controls, bugs and performance issues.</p>
          <p>For indie developers, structured playtests turn player opinions into useful feedback tied to a particular game build. For playtesters, trying an unfamiliar game is a chance to share clear observations about the experience. Whether you want to find playtesters for your own game or become a playtester yourself, the guides below explain how to get started.</p>
        </div>
        <div className="mt-5 grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
          {[
            { href: "/playtesting", title: "What is playtesting?", description: "Understand what a playtest reveals." },
            { href: "/find-playtesters", title: "Find playtesters", description: "Plan a focused test for your game." },
            { href: "/become-a-playtester", title: "Become a playtester", description: "Learn how to test games and report findings." },
            { href: "/guides/playtest-feedback", title: "Write useful feedback", description: "Make your observations actionable." },
          ].map(guide => <Link key={guide.href} href={guide.href} className="min-w-0 rounded-xl border border-white/10 bg-white/[0.025] p-4 transition hover:border-[#77f29b]/50 focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-[#77f29b]"><h3 className="font-semibold text-[#77f29b]">{guide.title}</h3><p className="mt-2 text-sm leading-6 text-zinc-400">{guide.description}</p></Link>)}
        </div>
        <div className="mt-6 flex flex-wrap items-center gap-3 border-t border-white/10 pt-5">
          <p className="text-sm font-semibold text-white">Share Playtested with indie developers and players:</p>
          <a href="https://twitter.com/intent/tweet?text=Discover%20indie%20games%20and%20get%20structured%20playtest%20feedback%20with%20Playtested&url=https%3A%2F%2Fplaytested.co.uk%2F" target="_blank" rel="noopener noreferrer" className="rounded-md border border-white/15 px-3 py-2 text-sm text-zinc-300 transition hover:border-[#77f29b]/50 hover:text-white">Share on X</a>
          <a href="https://bsky.app/intent/compose?text=Discover%20indie%20games%20and%20get%20structured%20playtest%20feedback%20with%20Playtested%20https%3A%2F%2Fplaytested.co.uk%2F" target="_blank" rel="noopener noreferrer" className="rounded-md border border-white/15 px-3 py-2 text-sm text-zinc-300 transition hover:border-[#77f29b]/50 hover:text-white">Share on Bluesky</a>
        </div>
        <div className="mt-8 grid gap-4 rounded-xl border border-white/10 bg-white/[0.02] p-5 sm:grid-cols-2 sm:p-6">
          <div>
            <h3 className="font-semibold text-white">Read the evidence in context</h3>
            <p className="mt-2 text-sm leading-7 text-zinc-400">
              A game profile can bring together the developer&apos;s listing,
              activity from specific playtest builds and any assessment that
              has been recorded. Not every game has tester responses or an
              assessment. Community feedback and independent checks are shown
              separately so you can see what information is available.
            </p>
            <Link href="/playtesting" className="mt-3 inline-block text-sm text-[#77f29b] underline underline-offset-4">
              How playtesting works
            </Link>
          </div>
          <div>
            <h3 className="font-semibold text-white">Make feedback useful</h3>
            <p className="mt-2 text-sm leading-7 text-zinc-400">
              When a playtest is open, testers can focus on the build they
              played and describe what happened, where it happened and what
              they expected instead. Clear observations help a developer
              understand a report without treating one person&apos;s experience
              as a promise about every device or future update.
            </p>
            <Link href="/guides/playtest-feedback" className="mt-3 inline-block text-sm text-[#77f29b] underline underline-offset-4">
              Tips for writing actionable feedback
            </Link>
          </div>
        </div>
      </section>

      <section
        id="about"
        className="mt-10 border-t border-white/[0.08] bg-[#0e110f]"
      >
        <div className="mx-auto grid max-w-7xl gap-6 px-6 py-10 md:grid-cols-2 md:items-center">
          <div>
            <p className="mb-2 text-xs tracking-[0.2em] text-[#77f29b]">
              THE IDEA
            </p>
            <h2 className="font-[family-name:var(--font-display)] text-2xl font-bold">
              Let machines handle the repetitive work.
              <br />
              Keep people at the heart of gaming.
            </h2>
          </div>

          <div className="max-w-xl space-y-4 text-sm leading-7 text-zinc-400">
            <p>Structured playtest questions keep feedback about gameplay,
              controls and performance tied to the build people played.</p>
            <p>Developers get structured feedback to help improve their games.
              Players share honest experiences, discover games through community
              ratings, and help shape a community they want to be part of.
              Thoughtful criticism matters just as much as praise.</p>
            <p>AI-use disclosures explain how developers say a game was made.
              They are context, not a guarantee of quality or independent proof.</p>
          </div>
        </div>
      </section>

    </main>
  );
}
