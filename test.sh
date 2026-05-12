#!/usr/bin/env bash
# ─────────────────────────────────────────────────────────────────────────────
# ZephyrTravel Fraud Agent — manual test suite
# Usage:  chmod +x test.sh && ./test.sh
#
# Targets the agent directly on port 8000.
# Set AGENT_URL to point at a different host/port if needed.
# ─────────────────────────────────────────────────────────────────────────────

AGENT_URL="${AGENT_URL:-http://localhost:8000}"
BOLD="\033[1m"
GREEN="\033[32m"
YELLOW="\033[33m"
RED="\033[31m"
CYAN="\033[36m"
DIM="\033[2m"
RESET="\033[0m"

sep() { echo -e "\n${CYAN}━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━${RESET}"; }
title() { sep; echo -e "${BOLD}$1${RESET}\n"; }

# Print rounding-friendly seconds line after each timed request.
print_request_time() {
  local secs="$1"
  printf '%b⏱  request time:%b %.3fs%b\n' "${DIM}" "${CYAN}" "${secs}" "${RESET}"
}

# POST /score with JSON body; pretty-print response; emit wall time from curl.
post_score_timed() {
  local json_body="$1"
  local outfile
  outfile="$(mktemp "${TMPDIR:-/tmp}/zfs-test.XXXXXX")"

  local elapsed
  elapsed="$(
    curl -sS -o "$outfile" -w '%{time_total}' \
      -X POST "${AGENT_URL}/score" \
      -H "Content-Type: application/json" \
      -d "${json_body}"
  )"

  python3 -m json.tool <"$outfile" 2>/dev/null || cat "$outfile"
  rm -f "$outfile"
  print_request_time "${elapsed}"
  echo
}

# GET helper (e.g. /health): pretty JSON when possible + time.
get_json_timed() {
  local path="$1"
  local outfile
  outfile="$(mktemp "${TMPDIR:-/tmp}/zfs-test.XXXXXX")"

  local elapsed
  elapsed="$(
    curl -sS -o "$outfile" -w '%{time_total}' \
      "${AGENT_URL}${path}"
  )"

  python3 -m json.tool <"$outfile" 2>/dev/null || cat "$outfile"
  rm -f "$outfile"
  print_request_time "${elapsed}"
  echo
}

# POST expecting non-JSON (e.g. 422): print HTTP code line + elapsed.
post_expect_status_timed() {
  local json_body="$1"

  local code_elapsed
  code_elapsed="$(
    curl -sS -o /dev/null -w '%{http_code} %{time_total}' \
      -X POST "${AGENT_URL}/score" \
      -H "Content-Type: application/json" \
      -d "${json_body}"
  )"

  local code elapsed
  read -r code elapsed <<<"${code_elapsed}"
  printf "HTTP status: %s\n" "${code}"
  print_request_time "${elapsed}"
  echo
}

# ─── 0. Health check ──────────────────────────────────────────────────────────
title "0 · Health check"
get_json_timed "/health"

# ─── 1. Clean transaction — expected: APPROVE ─────────────────────────────────
title "1 · Clean transaction  →  expected APPROVE (score 0–30)"
post_score_timed '{
    "user_id": "zfs-test-user",
    "transaction_id": "test-clean-001",
    "amount": 850.00,
    "currency": "USD",
    "email": "loyal.customer@gmail.com",
    "ip_address": "85.214.132.117",
    "ip_country": "DE",
    "billing_country": "DE",
    "shipping_country": "DE",
    "bin_number": "424242",
    "card_holder_name": "Klaus Weber",
    "merchant_category": "travel"
  }'

# ─── 2. Disposable email — expected: REVIEW / DECLINE ────────────────────────
title "2 · Disposable email  →  expected REVIEW or DECLINE"
post_score_timed '{
    "user_id": "zfs-test-user",
    "transaction_id": "test-disposable-002",
    "amount": 1200.00,
    "currency": "USD",
    "email": "burner@mailinator.com",
    "ip_address": "91.108.4.55",
    "ip_country": "NL",
    "billing_country": "US",
    "shipping_country": "US",
    "bin_number": "510000",
    "card_holder_name": "John Doe"
  }'

# ─── 3. Geo mismatch — expected: REVIEW ──────────────────────────────────────
title "3 · Geo mismatch (billing=US, IP=RU)  →  expected REVIEW"
post_score_timed '{
    "user_id": "zfs-test-user",
    "transaction_id": "test-geo-003",
    "amount": 2400.00,
    "currency": "USD",
    "email": "traveler@outlook.com",
    "ip_address": "185.220.101.45",
    "ip_country": "RU",
    "billing_country": "US",
    "shipping_country": "US",
    "bin_number": "411111",
    "card_holder_name": "Sarah Miller"
  }'

# ─── 4. Dubai Fraud Storm — all signals — expected: DECLINE ──────────────────
title "4 · Dubai Fraud Storm — all signals hot  →  expected DECLINE (score 71+)"
post_score_timed '{
    "user_id": "zfs-test-user",
    "transaction_id": "test-storm-004",
    "amount": 9000.00,
    "currency": "USD",
    "email": "target@tempmail.com",
    "ip_address": "109.70.100.23",
    "ip_country": "RO",
    "billing_country": "AE",
    "shipping_country": "AE",
    "bin_number": "521234",
    "card_holder_name": "Ahmed Al Rashid",
    "merchant_category": "luxury_travel"
  }'

# ─── 5. Round-number amount (card testing) — expected: REVIEW ────────────────
title "5 · Round-number amount \$5000 — card testing pattern  →  expected REVIEW"
post_score_timed '{
    "user_id": "zfs-test-user",
    "transaction_id": "test-round-005",
    "amount": 5000.00,
    "currency": "USD",
    "email": "carder@protonmail.com",
    "ip_address": "194.165.16.201",
    "ip_country": "UA",
    "billing_country": "GB",
    "shipping_country": "GB",
    "bin_number": "530123",
    "card_holder_name": "James Smith"
  }'

# ─── 6. High amount — expected: REVIEW / DECLINE ─────────────────────────────
title "6 · High amount \$8500 — over threshold  →  expected REVIEW or DECLINE"
post_score_timed '{
    "user_id": "zfs-test-user",
    "transaction_id": "test-high-006",
    "amount": 8500.00,
    "currency": "USD",
    "email": "bigspender@yahoo.com",
    "ip_address": "212.58.246.90",
    "ip_country": "GB",
    "billing_country": "GB",
    "shipping_country": "AE",
    "bin_number": "371449",
    "card_holder_name": "Richard Thompson",
    "merchant_category": "luxury_travel"
  }'

# ─── 7. Legitimate UAE luxury traveler — expected: APPROVE / REVIEW ───────────
title "7 · Legitimate UAE luxury traveler (matching IP + history)  →  expected APPROVE or low REVIEW"
post_score_timed '{
    "user_id": "zfs-test-user",
    "transaction_id": "test-legit-uae-007",
    "amount": 3200.00,
    "currency": "AED",
    "email": "vip.customer@icloud.com",
    "ip_address": "176.102.176.44",
    "ip_country": "AE",
    "billing_country": "AE",
    "shipping_country": "AE",
    "bin_number": "412345",
    "card_holder_name": "Mohammed Al Maktoum",
    "merchant_category": "luxury_travel"
  }'

# ─── 8. Saudi Arabia + disposable email + geo mismatch — expected: DECLINE ───
title "8 · SA billing + disposable email + IP mismatch  →  expected DECLINE"
post_score_timed '{
    "user_id": "zfs-test-user",
    "transaction_id": "test-sa-attack-008",
    "amount": 7500.00,
    "currency": "USD",
    "email": "throw@yopmail.com",
    "ip_address": "5.188.206.14",
    "ip_country": "BR",
    "billing_country": "SA",
    "shipping_country": "SA",
    "bin_number": "601100",
    "card_holder_name": "Khalid Al Saud",
    "merchant_category": "luxury_travel"
  }'

# ─── 9. New user + high amount — expected: REVIEW ────────────────────────────
title "9 · New user + high amount (no history)  →  expected REVIEW"
post_score_timed '{
    "user_id": "zfs-test-user",
    "transaction_id": "test-newuser-009",
    "amount": 4750.00,
    "currency": "EUR",
    "email": "brand.new.user.2026@gmail.com",
    "ip_address": "77.111.245.30",
    "ip_country": "FR",
    "billing_country": "FR",
    "shipping_country": "FR",
    "bin_number": "510000",
    "card_holder_name": "Marie Dupont",
    "merchant_category": "travel"
  }'

# ─── 10. Missing ip_country (gateway didn't resolve) — expected: handles gracefully ──
title "10 · Missing ip_country — agent must not crash  →  expected valid response"
post_score_timed '{
    "user_id": "zfs-test-user",
    "transaction_id": "test-no-ipcountry-010",
    "amount": 620.00,
    "currency": "USD",
    "email": "user@hotmail.com",
    "ip_address": "203.0.113.42",
    "billing_country": "AU",
    "shipping_country": "AU",
    "bin_number": "356600",
    "card_holder_name": "Liam Johnson"
  }'

# ─── 11. Validation error — missing required field ────────────────────────────
title "11 · Validation error — missing 'email'  →  expected HTTP 422"
post_expect_status_timed '{
    "user_id": "zfs-test-user",
    "amount": 500.00,
    "currency": "USD",
    "ip_address": "1.2.3.4",
    "billing_country": "US",
    "shipping_country": "US",
    "bin_number": "411111"
  }'

# ─── 12. Currency other than USD (AED) ───────────────────────────────────────
title "12 · AED currency, mid-range amount  →  expected APPROVE or REVIEW"
post_score_timed '{
    "user_id": "zfs-test-user",
    "transaction_id": "test-aed-012",
    "amount": 1850.00,
    "currency": "AED",
    "email": "customer@mail.ru",
    "ip_address": "176.59.32.11",
    "ip_country": "RU",
    "billing_country": "AE",
    "shipping_country": "AE",
    "bin_number": "357100",
    "card_holder_name": "Dmitri Volkov",
    "merchant_category": "travel"
  }'

sep
echo -e "\n${GREEN}${BOLD}All test cases complete.${RESET}"
echo -e "Docs available at: ${AGENT_URL}/docs\n"
