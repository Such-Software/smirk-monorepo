import XCTest

final class ReviewRelaunch: XCTestCase {
    func testDecisionSurvivesRelaunch() {
        let app = XCUIApplication(bundleIdentifier: "cash.smirk.prototype")
        app.launch()
        let webView = app.webViews.firstMatch
        XCTAssertTrue(webView.waitForExistence(timeout: 15))
        let review = webView.buttons["Review request"]
        let accept = webView.buttons["Accept sample swap"]
        if !review.waitForExistence(timeout: 2) && !accept.exists {
            let newSample = webView.buttons["New sample"]
            XCTAssertTrue(newSample.waitForExistence(timeout: 10))
            newSample.tap()
        }
        if review.waitForExistence(timeout: 2) { review.tap() }
        XCTAssertTrue(accept.waitForExistence(timeout: 5))
        app.terminate()
        app.launch()
        XCTAssertTrue(accept.waitForExistence(timeout: 10))
        let attachment = XCTAttachment(screenshot: XCUIScreen.main.screenshot())
        attachment.name = "Smirk sample swap review"
        attachment.lifetime = .keepAlways
        add(attachment)
        accept.tap()
        let accepted = webView.descendants(matching: .any)
            .matching(NSPredicate(format: "label == %@", "Sample swap accepted")).firstMatch
        XCTAssertTrue(accepted.waitForExistence(timeout: 5))
        app.terminate()
        app.launch()
        XCTAssertTrue(accepted.waitForExistence(timeout: 10))
        XCTAssertFalse(accept.exists)
        let returnLink = webView.links["Return to current sample"]
        if returnLink.exists { returnLink.tap() }
        webView.buttons["New sample"].tap()
        webView.links["View previous sample"].tap()
        XCTAssertTrue(accepted.waitForExistence(timeout: 5))
        XCTAssertFalse(accept.exists)
    }
}
