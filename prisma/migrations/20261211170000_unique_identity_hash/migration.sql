-- One verified identity (BVN/NIN) can belong to only one PaySplit user.
-- Only the keyed hash is stored, never the number. NULLs (not yet verified) are allowed many times.
CREATE UNIQUE INDEX "User_identityNumberHash_key" ON "User"("identityNumberHash");
