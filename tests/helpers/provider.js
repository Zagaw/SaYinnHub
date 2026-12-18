import request from "supertest";
import { createProviderAdministrator } from "../../server/provider.js";

export const operatorDetails = {
  name: "Test Provider",
  username: "provider-admin",
  email: "provider@example.com",
  phone: "+959912345678",
  password: "ProviderSetup123!",
};
export async function providerAgent(db, app) {
  await createProviderAdministrator(db, operatorDetails);
  const agent = request.agent(app);
  await agent
    .post("/api/v1/auth/login")
    .send({
      shopCode: "provider",
      username: operatorDetails.username,
      password: operatorDetails.password,
    })
    .expect(200);
  return agent;
}

export async function provisionCustomer(provider, app, input) {
  const { password = "StrongPassword123!", ...details } = input;
  const response = await provider
    .post("/api/v1/provider/customers")
    .send(details)
    .expect(201);
  const owner = request.agent(app);
  await owner
    .post("/api/v1/auth/login")
    .send({
      shopCode: response.body.shopCode,
      username: details.username,
      password: response.body.temporaryPassword,
    })
    .expect(200);
  await owner
    .put("/api/v1/profile/password")
    .send({
      currentPassword: response.body.temporaryPassword,
      password,
      confirmPassword: password,
    })
    .expect(200);
  return { response, owner };
}
