-- 011: search by meaning with pgvector (book lessons 19.13 to 19.15).
--
-- An embedding is a list of numbers made from a text, so that texts with similar meaning get
-- similar numbers. The model is bge-m3, which gives 1,024 numbers, so the columns are
-- vector(1024): Postgres refuses a vector of any other length.
--
-- Vectors from two models can't be compared, so every row says which model made its vector and
-- every search asks for one model only.
CREATE EXTENSION IF NOT EXISTS vector;

-- One row per document, such as discounts.md.
CREATE TABLE public.policy_documents (
  org_id      text    NOT NULL CHECK (org_id <> ''),
  document_id integer GENERATED ALWAYS AS IDENTITY,
  file        text    NOT NULL CHECK (file <> ''),
  title       text    NOT NULL CHECK (title <> ''),
  updated_by  text    NOT NULL CHECK (updated_by <> ''),
  updated_at  timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (org_id, document_id),
  UNIQUE (org_id, file)
);
COMMENT ON TABLE public.policy_documents IS 'The policy documents of each company.';

-- One row per rule. The file and the line are the citation. The company, the text and the vector
-- are in the SAME row, so the search can filter by company while it looks for near vectors.
CREATE TABLE public.policy_passages (
  org_id          text    NOT NULL,
  document_id     integer NOT NULL,
  line            integer NOT NULL CHECK (line > 0),
  content         text    NOT NULL CHECK (content <> ''),
  embedding       vector(1024) NOT NULL,
  embedding_model text    NOT NULL CHECK (embedding_model <> ''),
  PRIMARY KEY (org_id, document_id, line),
  FOREIGN KEY (org_id, document_id) REFERENCES public.policy_documents (org_id, document_id)
);
COMMENT ON TABLE public.policy_passages IS 'One rule of a policy document, with its line number and embedding.';

-- HNSW finds near vectors without comparing them all. It is approximate, and on a small table
-- Postgres rightly ignores it. vector_cosine_ops goes with the <=> operator the searches use.
CREATE INDEX policy_passages_by_meaning ON public.policy_passages USING hnsw (embedding vector_cosine_ops);

-- The same lock as every other table with an org_id (migration 008).
DO $$
DECLARE
  t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['public.policy_documents', 'public.policy_passages'] LOOP
    EXECUTE format('ALTER TABLE %s ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE %s FORCE ROW LEVEL SECURITY', t);
    EXECUTE format(
      'CREATE POLICY own_company ON %s
         USING (org_id = current_setting(''app.tenant_id'', true))
         WITH CHECK (org_id = current_setting(''app.tenant_id'', true))', t);
    EXECUTE format('REVOKE TRUNCATE ON %s FROM PUBLIC, sales_connector, CURRENT_USER', t);
  END LOOP;
END
$$;

-- What the tools need and no more: search reads, and add_policy_document replaces a document's
-- rules. Postgres can't see the person's role, so "admins only" is checked in the tool.
GRANT SELECT, INSERT ON public.policy_documents TO sales_connector;
GRANT UPDATE (title, updated_by, updated_at) ON public.policy_documents TO sales_connector;
GRANT SELECT, INSERT, DELETE ON public.policy_passages TO sales_connector;

-- Products get a sentence that says what they are for, and its embedding.
ALTER TABLE public.products
  ADD COLUMN description text CHECK (description <> ''),
  ADD COLUMN description_embedding vector(1024),
  ADD COLUMN description_model text,
  ADD CONSTRAINT products_embedding_names_its_model CHECK ((description_embedding IS NULL) = (description_model IS NULL));
COMMENT ON COLUMN public.products.description IS 'One sentence about what the product is and is used for.';
COMMENT ON COLUMN public.products.description_embedding IS 'The description as numbers, for search by meaning. Use the find_products tool.';

-- For the sample products of every company that has a copy. This runs as the owner, who sees all
-- companies on Neon.
UPDATE public.products AS p SET description = d.description
FROM (VALUES
  ('Basmati Rice 5kg',       'Long-grain aromatic white rice for biryani, pulao and guests.'),
  ('Sella Rice 5kg',         'Parboiled rice whose grains stay firm and separate, for catering and big batches.'),
  ('Black Tea 950g',         'Strong loose leaf tea for milky chai, in a large pack for offices and canteens.'),
  ('Green Tea 25 bags',      'Light tea bags without milk, a low-caffeine hot drink for after meals.'),
  ('White Sugar 5kg',        'Refined white sugar for sweetening drinks, baking and desserts.'),
  ('Brown Sugar 1kg',        'Unrefined sugar with a caramel taste, for coffee, cakes and biscuits.'),
  ('Chana Dal 1kg',          'Split chickpeas, a filling source of protein for lentil curry and stews.'),
  ('Masoor Dal 1kg',         'Red lentils that cook quickly, for a simple daily lentil soup.'),
  ('Moong Dal 1kg',          'Split mung beans that are light and easy to digest, for khichdi and for people who are ill.'),
  ('Canola Oil 5L',          'Neutral cooking oil in a large can, for deep frying in restaurants.'),
  ('Sunflower Oil 1L',       'Light cooking oil in a bottle, for everyday frying and salad dressing at home.'),
  ('Red Chilli Powder 200g', 'Ground hot chillies that make food spicy and red.'),
  ('Turmeric Powder 200g',   'Ground yellow root that gives curry its colour and an earthy taste.'),
  ('Garam Masala 100g',      'A warm blend of ground spices, added at the end of cooking meat and curries.')
) AS d (name, description)
WHERE p.name = d.name;
