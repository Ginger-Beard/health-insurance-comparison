import AboutThisEstimate from '@/components/AboutThisEstimate';
import ComparisonSummary from '@/components/ComparisonSummary';
import FirstRunIntro from '@/components/FirstRunIntro';
import Header from '@/components/Header';
import { HydrationGate } from '@/components/HydrationGate';
import NetworkPricesCard, { NetworkPricesProvider } from '@/components/NetworkPrices';
import OddsSection from '@/components/OddsSection';
import { PlanCards } from '@/components/PlanCard';
import PlanCostsPanel from '@/components/PlanCostsPanel';
import { PlanEditorProvider } from '@/components/PlanEditor';
import PlanSetPanel from '@/components/PlanSetPanel';
import AdvancedSection from '@/components/AdvancedSection';
import ModeNotice from '@/components/ModeNotice';
import MoreOptions from '@/components/MoreOptions';
import TaxStep from '@/components/TaxStep';
import { SimulationProvider } from '@/components/SimulationProvider';
import StickyLeader from '@/components/StickyLeader';
import CoveragePanel from '@/components/TierSelector';
import { WorkspaceProvider } from '@/lib/workspaceStore';

export default function Home() {
  return (
    <WorkspaceProvider>
      <SimulationProvider>
        <NetworkPricesProvider>
          <PlanEditorProvider>
            <main className="min-h-screen overflow-x-hidden pb-24 lg:pb-10">
              <div className="mx-auto w-full max-w-[84rem] box-border px-4 sm:px-6">
                <Header />
                <HydrationGate>
                  <FirstRunIntro />
                  <div className="grid min-w-0 gap-6 lg:grid-cols-[minmax(0,25rem)_minmax(0,1fr)] lg:gap-8">
                    {/* Setup: four steps, optional plan-rule toggles, then the detailed estimate's inputs */}
                    <div className="min-w-0 space-y-4" aria-label="Your setup" role="region">
                      <PlanSetPanel />
                      <CoveragePanel />
                      <PlanCostsPanel />
                      <TaxStep />
                      <MoreOptions />
                      <AdvancedSection />
                    </div>

                    {/* Results */}
                    <div id="results" className="min-w-0 space-y-6 scroll-mt-4" aria-label="Results" role="region">
                      <ModeNotice />
                      <ComparisonSummary />
                      <OddsSection />
                      <PlanCards />
                      <NetworkPricesCard />
                      <AboutThisEstimate />
                    </div>
                  </div>
                  <StickyLeader />
                </HydrationGate>

                <footer className="mt-10 border-t border-line pt-4 text-center text-xs text-gray-600">
                  For comparison only. Not insurance, tax or financial advice.
                </footer>
              </div>
            </main>
          </PlanEditorProvider>
        </NetworkPricesProvider>
      </SimulationProvider>
    </WorkspaceProvider>
  );
}
