import Testing
@testable import InLoopKit

/// The loop page's empty moodboard suggests what to pin, from the loop's type, else its goal.
@Suite("Moodboard ideas")
struct MoodIdeasTests {
    @Test func aLoopTypeWins() {
        let ideas = MoodIdeas.forLoop(type: "event", goal: "A one-page site for a bakery")
        #expect(ideas.count == 3)
        #expect(ideas.first?.text == "Venues, tables or flowers you love")
    }

    @Test func fromScratchOrNoTypeGoesByTheGoal() {
        #expect(MoodIdeas.forLoop(type: "open", goal: "A 10k plan that fits around school drop-offs.").first?.kind == .photo)
        #expect(MoodIdeas.forLoop(type: nil, goal: "A 10k plan that fits around school drop-offs.") == MoodIdeas.ideas["coaching"])
        #expect(MoodIdeas.forLoop(type: nil, goal: "A one-page site for a sourdough bakery") == MoodIdeas.ideas["website"])
        #expect(MoodIdeas.forLoop(type: nil, goal: "", title: "Garden party") == MoodIdeas.ideas["event"])
    }

    @Test func wholeWordsOnly() {
        // "brandy" isn't a brand, "sitemap" isn't a site.
        #expect(MoodIdeas.guess(from: "brandy tasting notes sitemap") == nil)
    }

    @Test func anUnknownTypeOrGoalGetsTheGeneralThree() {
        #expect(MoodIdeas.forLoop(type: "someones-own-loop", goal: "") == MoodIdeas.general)
        #expect(MoodIdeas.forLoop(type: nil, goal: "Sort out the attic") == MoodIdeas.general)
    }
}
