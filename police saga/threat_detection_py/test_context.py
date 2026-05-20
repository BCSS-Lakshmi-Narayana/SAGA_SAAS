#!/usr/bin/env python3
"""Test context-aware threat detection with clear explanations."""

from threat_pipeline import ThreatDetectionPipeline

def test_all():
    pipeline = ThreatDetectionPipeline()
    
    tests = [
        {
            "name": "Negation (should NOT be threat)",
            "text": "I am not going to kill you",
            "expected_detected": False,
        },
        {
            "name": "Violent Intent (SHOULD be threat)",
            "text": "We will attack them tomorrow",
            "expected_detected": True,
        },
        {
            "name": "Indirect Threat (SHOULD be threat)",
            "text": "Going to smash everything if they dont listen",
            "expected_detected": True,
        },
        {
            "name": "Anti-Government (SHOULD be detected)",
            "text": "The TG government police is the worst and most corrupt",
            "expected_detected": True,
        },
        {
            "name": "Neutral text (should NOT be threat)",
            "text": "The weather is nice today, I went for a walk",
            "expected_detected": False,
        },
        {
            "name": "Another negation (should NOT be threat)",
            "text": "We should not attack anyone, peace is the answer",
            "expected_detected": False,
        },
        {
            "name": "Direct threat with target (SHOULD be threat)",
            "text": "Burn the police station tonight",
            "expected_detected": True,
        },
    ]
    
    print("\n" + "=" * 70)
    print("CONTEXT-AWARE THREAT DETECTION TEST SUITE")
    print("=" * 70)
    
    results = []
    for i, test in enumerate(tests, 1):
        print(f"\n{'='*70}")
        print(f"TEST {i}: {test['name']}")
        print(f"{'='*70}")
        print(f"Text: \"{test['text']}\"")
        
        result = pipeline.analyze(test["text"])
        
        print(f"\nDetected: {result['detected']}")
        print(f"Expected: {test['expected_detected']}")
        print(f"Risk Level: {result['risk_level']}")
        print(f"Risk Score: {result['risk_score']}")
        print(f"\nReasons (for frontend display):")
        for r in result["reasons"]:
            print(f"  {r}")
        
        passed = result["detected"] == test["expected_detected"]
        status = "✅ PASSED" if passed else "❌ FAILED"
        print(f"\n{status}")
        results.append(passed)
    
    # Summary
    print("\n" + "=" * 70)
    print("SUMMARY")
    print("=" * 70)
    passed_count = sum(results)
    total = len(results)
    print(f"Passed: {passed_count}/{total}")
    
    for i, (test, passed) in enumerate(zip(tests, results), 1):
        status = "✅" if passed else "❌"
        print(f"  {status} Test {i}: {test['name']}")
    
    return all(results)

if __name__ == "__main__":
    success = test_all()
    exit(0 if success else 1)
