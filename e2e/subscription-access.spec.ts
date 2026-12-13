import { test, expect } from "@playwright/test";
import { loginAsTestUser } from "./helpers/authFixture";

const STUDENT_USER = {
  uid: "subscription-e2e-student",
  email: "subscription-e2e-student@example.com",
  name: "قوتابی تاقیکردنەوە",
  grade: "12",
  stream: "scientific" as const,
  activeSubject: "chemistry",
  schoolName: "ئامادەیی زانا",
};

const ACCESS_REQUIRED_HEADING = "ئەم بەشە پێویستی بە بەشداریکردنی چالاک هەیە";

test.describe("Subscription access control — UI entry points", () => {
  test("active trial can open pedagogy and labs through direct URLs", async ({ page }) => {
    await loginAsTestUser(page, STUDENT_USER, {
      status: "trial",
      trial_active: true,
      subscription_active: false,
      is_expired: false,
      plan_id: null,
    });

    for (const path of ["/pedagogy", "/labs"]) {
      await page.goto(path);
      await expect(page).toHaveURL(new RegExp(path.replace("/", "\\/")));
      await expect(page.getByRole("heading", { name: ACCESS_REQUIRED_HEADING })).toHaveCount(0);
    }
  });

  test("active paid subscription can open protected routes", async ({ page }) => {
    await loginAsTestUser(page, STUDENT_USER, {
      status: "active",
      trial_active: false,
      subscription_active: true,
      is_expired: false,
      plan_id: "e2e-paid",
    });

    await page.goto("/labs");
    await expect(page.getByRole("heading", { name: ACCESS_REQUIRED_HEADING })).toHaveCount(0);
  });

  test("expired subscription is denied on direct pedagogy and labs URLs", async ({ page }) => {
    await loginAsTestUser(page, STUDENT_USER, {
      status: "expired",
      trial_active: false,
      subscription_active: false,
      is_expired: true,
      plan_id: null,
    });

    for (const path of ["/pedagogy", "/labs"]) {
      await page.goto(path);
      await expect(page.getByRole("heading", { name: ACCESS_REQUIRED_HEADING })).toBeVisible();
    }
  });

  test("inactive/cancelled subscription is denied while free profile remains available", async ({ page }) => {
    await loginAsTestUser(page, STUDENT_USER, {
      status: "inactive",
      trial_active: false,
      subscription_active: false,
      is_expired: false,
      plan_id: null,
    });

    await page.goto("/chat");
    await expect(page.getByRole("heading", { name: ACCESS_REQUIRED_HEADING })).toBeVisible();

    await page.goto("/profile");
    await expect(page.getByText(STUDENT_USER.name).first()).toBeVisible({ timeout: 10000 });
  });

  test("unavailable entitlement service fails closed for protected routes", async ({ page }) => {
    await loginAsTestUser(page, STUDENT_USER, {
      ok: false,
      status: "unavailable",
      trial_active: false,
      subscription_active: false,
      is_expired: false,
      error: "DATABASE_UNAVAILABLE",
    });

    await page.goto("/labs");
    await expect(page.getByRole("heading", { name: ACCESS_REQUIRED_HEADING })).toBeVisible();
  });
});
