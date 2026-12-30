import {
  checkCalendarParsing,
  checkCalendarAnchors,
  checkExplicitRanges,
  checkBareRanges,
  checkCalendarTools,
  checkTimeZoneAbbreviations,
} from './smoke/calendar';
import {
  checkPlanShape,
  checkWeekdayAmbiguity,
  checkBareHourDates,
  checkTimestampFormats,
  checkClockAmbiguity,
  checkRangeChoices,
  checkClockChoiceGrounding,
} from './smoke/clock-choices';
import {
  checkClockCorrections,
  checkClockSetters,
  checkSetterRanges,
  checkClockEndpointOrder,
  checkShiftedClockValidation,
  checkClockChoiceDependencies,
} from './smoke/clock-setters';
import {
  checkMalformedSetters,
  checkFinishClockRanges,
  checkEndpointAlternatives,
  checkIndependentSetters,
  checkAnchoredRanges,
  checkDualEndpointShifts,
  checkAnchoredClockFormats,
} from './smoke/range-endpoints';
import {
  checkPreflight,
  checkReferenceClockComposition,
  checkExplicitOffsets,
  checkReferenceCommandScope,
  checkSingularRangeConflicts,
} from './smoke/reference-clocks';
import { checkReferenceFallback, checkCalendarTransitions } from './smoke/reference-fallback';
import {
  checkRequiredOperands,
  checkSignedReferenceShifts,
  checkShiftValidation,
  checkRangeArithmetic,
  checkRangeOwnership,
  checkRelativeDayShifts,
  checkCompoundShiftLanguage,
} from './smoke/reference-shifts';

async function main() {
  await checkPreflight();
  await checkReferenceClockComposition();
  await checkExplicitOffsets();
  await checkReferenceCommandScope();
  await checkSingularRangeConflicts();
  await checkMalformedSetters();
  const finishClockRangePlan = await checkFinishClockRanges();
  await checkEndpointAlternatives();
  await checkIndependentSetters(finishClockRangePlan);
  await checkAnchoredRanges();
  await checkDualEndpointShifts();
  await checkAnchoredClockFormats();
  await checkPlanShape();
  await checkWeekdayAmbiguity();
  await checkBareHourDates();
  await checkTimestampFormats();
  const selectableCleanShiftClockClarification = await checkClockAmbiguity();
  await checkRangeChoices();
  await checkClockChoiceGrounding();
  await checkRequiredOperands();
  await checkSignedReferenceShifts();
  await checkShiftValidation();
  await checkRangeArithmetic();
  await checkRangeOwnership();
  await checkRelativeDayShifts();
  await checkCompoundShiftLanguage();
  await checkClockCorrections();
  await checkClockSetters();
  await checkSetterRanges();
  await checkClockEndpointOrder();
  await checkShiftedClockValidation();
  await checkClockChoiceDependencies(selectableCleanShiftClockClarification);
  await checkReferenceFallback();
  await checkCalendarTransitions();
  await checkCalendarParsing();
  await checkCalendarAnchors();
  await checkExplicitRanges();
  await checkBareRanges();
  await checkCalendarTools();
  await checkTimeZoneAbbreviations();
}


main().catch((error: unknown) => {
  console.error(error);
  process.exit(1);
});
