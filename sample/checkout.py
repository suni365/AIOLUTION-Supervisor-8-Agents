"""In-memory checkout fixture. No network or payment provider."""
def checkout(payment_id, upstream_ready, captured):
    if payment_id in captured:
        return 200
    if not upstream_ready:
        return 504
    captured.add(payment_id)
    return 200


def verify():
    captured = set()
    cases = [
        ("Successful checkout", checkout("first", True, captured) == 200),
        ("Upstream timeout", checkout("timed-out", False, captured) == 504 and "timed-out" not in captured),
        ("Duplicate submission", checkout("first", True, captured) == 200 and captured == {"first"}),
    ]
    return cases
