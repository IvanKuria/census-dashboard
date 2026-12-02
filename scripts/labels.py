"""data/parquet/census.parquet -> data/labels.json: plain-English labels for every NASS term the app shows.

Kinds (see docs/contract.md): topic (GROUP_DESC), commodity (COMMODITY_DESC), measure (STATISTICCAT_DESC|UNIT_DESC),
breakdown (DOMAIN_DESC), category (DOMAINCAT_DESC), who, code.

Labels come from rules below; data/labels.overrides.json (hand-checked) wins over the rules, field by field.
Definitions ('help') are short quotes from NASS documents only, each with its document and page in 'source':
  B22 = 2022 Census of Agriculture, Volume 1, Appendix B (General Explanation and Census Report Form)
  I22 = 2022 Census of Agriculture, Volume 1, Introduction
  B17 = 2017 Census of Agriculture, Volume 1, Appendix B (for terms the 2022 appendix no longer defines)
  QS  = Quick Stats Glossary (January 2015)

  python scripts/labels.py            write data/labels.json
  python scripts/labels.py --review   also write the 200 most frequent values of each kind to stdout
"""
import json, pathlib, re, sys
import duckdb

root = pathlib.Path(__file__).resolve().parent.parent
P = root / 'data/parquet'
OUT = root / 'data/labels.json'
OVR = root / 'data/labels.overrides.json'


def B22(p): return f'NASS 2022 Census of Agriculture, Appendix B, p. B-{p}'
def B17(p): return f'NASS 2017 Census of Agriculture, Appendix B, p. B-{p}'
def QS(p): return f'NASS Quick Stats Glossary (January 2015), p. {p}'
I22 = 'NASS 2022 Census of Agriculture, Introduction, p. IX'

# ---------------------------------------------------------------- definitions (NASS wording, trimmed, never paraphrased in meaning)
D = {
    'producer': ('A person who is involved in making decisions for the farm operation, such as planting, harvesting, '
                 'livestock management and marketing. The producer may be the owner, a member of the owner\'s household, '
                 'a hired manager, a tenant, a renter or a sharecropper. Detailed demographic data were collected for up '
                 'to four producers per farm.', B22(16)),
    'principal_producer': ('Each producer was asked if they were a principal operator or senior partner. A principal producer '
                           'is a producer who indicated they were a principal operator. There may be multiple principal '
                           'producers on a farm. Each farm has at least one principal producer.', B17(20)),
    'nonprincipal_producer': ('A producer who did not indicate they were a principal operator or senior partner. There may be '
                              'no non-principal producers on a farm.', B17(20)),
    'primary_producer': ('One primary producer is designated for each farm. A primary producer is a principal producer '
                         '(comparable to the 2012 principal operator). If a farm reported several principal producers, the '
                         'primary producer is the one who made the most decisions for the farm.', B17(20)),
    'operators': ('Term used before 2017; the 2017 census replaced "operators" with "producers" (2017 Appendix B, p. B-16). '
                  'For most demographic characteristics, refers to data for up to three operators per farm.', QS(3)),
    'principal_operator': ('Term used before 2017. NASS describes the 2017 primary producer as comparable to the 2012 '
                           'principal operator, one per farm.', B17(20)),
    'operations': ('Depending upon the data series, operations may refer to farms, ranches, growers, or producers. '
                   'In census tables "farms" and "farms reporting" are equivalent: the number of farms reporting the item.',
                   QS(3) + '; ' + B22(8)),
    'farm': ('Any place from which $1,000 or more of agricultural products were produced and sold, or normally would have '
             'been sold, during the census year.', 'NASS 2022 Census of Agriculture, Introduction, p. VIII'),
    'legal_status': ('Classification of farms by legal status for federal tax purposes: family or individual (sole '
                     'proprietorship); partnership, registered or not registered under state law; corporation, family held or '
                     'other than family held; other, such as estate or trust, prison farm, grazing association or American '
                     'Indian reservation.', B22(6)),
    'tenure': ('Full owners operated only land they owned. Part owners operated land they owned and also land they rented '
               'from others. Tenants operated only land they rented from others or worked on shares for others.', B22(8)),
    'typology': ('Based on who owned the operation and gross cash farm income (GCFI): sales of crops and livestock, fees for '
                 'delivering commodities under production contracts, government payments and farm-related income. Family '
                 'farms are operations more than 50 percent owned by an operator\'s household and/or extended family.',
                 B22(8)),
    'naics': ('North American Industry Classification System. For the census, all agricultural production establishments '
              '(farms, ranches, nurseries, greenhouses, etc.) were classified by type of activity using the NAICS code.',
              B22(6)),
    'economic_class': ('Classification of farms by the sum of market value of agricultural products sold and Federal farm '
                       'program payments.', B22(6)),
    'farm_sales': ('Sales of all commodities from the entire farm. Sales are the gross market value before taxes and '
                   'production expenses of all agricultural products sold or removed from the place, regardless of who '
                   'received the payment. Excludes government payments.', QS(4) + '; ' + B22(12)),
    'farm_size': ('Farms were classified into size groups according to the total land area in the farm, including land '
                  'owned and operated as well as land rented from others.', B22(8)),
    'households_sharing': ('Households that received funds because they were only landlords, custom equipment producers, or '
                           'provided other production services were not included.', 'NASS 2022 Census of Agriculture, Appendix B, pp. B-7 to B-8'),
    'household_size': ('The count of people living in the households of the producers on the farm. If producers live in the '
                       'same household, the count is not duplicated.', B22(14)),
    'net_cash_income': ('Total sales, government payments and other farm-related income minus total farm expenses. '
                        'Depreciation is not used. Farms with net gains include those that broke even.', B22(13)),
    'decisionmaking': ('Questions were asked about each producer\'s involvement in farm-related decisions, including '
                       'day-to-day decisions, land use and/or crop decisions, livestock decisions, record keeping and/or '
                       'financial management, and estate planning or succession planning. Marketing decisions were added '
                       'in 2022.', B22(10)),
    'organic': ('Organic production according to USDA\'s National Organic Program (NOP), certified or exempt from '
                'certification.', B22(14)),
    'irrigated': ('All land watered by any artificial or controlled means, such as sprinklers, flooding, furrows or ditches, '
                  'sub-irrigation, and spreader dikes.', B22(10)),
    'acres_harvested': ('If two or more crops were harvested from the same land during the year (double cropping), the '
                        'acres were counted for each crop, so total acres of all crops harvested can exceed the acres of '
                        'cropland harvested.', B22(2)),
    'hired_labor': ('Total hired farm workers, including paid family members, by number of days worked. Excludes contract '
                    'laborers.', B22(10)),
    'expenses': ('Production expenses provided by the producers, partners, landlords (excluding property taxes) and '
                 'production contractors for the farm business.', B22(18)),
    'hispanic': ('Producers of Hispanic, Latino, or Spanish origin are found in all of the racial groups listed in the census '
                 'and were tabulated according to the race reported.', B22(10)),
    'race': ('Respondents were asked to mark one or more race categories: American Indian and Alaska Native, Asian, Black or '
             'African American, Native Hawaiian and Other Pacific Islander, and White.', B22(17)),
    'multi_race': ('Producers who reported more than one race on the census form.', B22(13)),
    'military': ('A person who currently or previously served on active duty in the U.S. Armed Forces.', B22(13)),
    'beginning': ('Producers operating on any operation for 10 years or less. They may be on farms with producers who are '
                  'not beginning producers.', B22(13)),
    'female_count': ('The total count of female producers involved in decisions for the operation. Detailed demographic data '
                     'are only available for up to four producers per farm.', B22(14)),
    'occupation': ('Farm or ranch work: the producer spent 50 percent or more of their work time farming or ranching. '
                   'Other: less than 50 percent.', B22(16)),
    'land_in_farms': ('Primarily agricultural land used for crops, pasture, or grazing; also woodland and wasteland that was '
                      'part of the farm producer\'s total operation. Includes land owned and operated and land rented from '
                      'others.', B22(11)),
    'gov_payments': ('Payments from the Conservation Reserve, Wetlands Reserve, Farmable Wetlands and Conservation Reserve '
                     'Enhancement programs; loan deficiency payments; disaster payments; other conservation programs; and '
                     'all other Federal farm programs under which payments were made directly to farm producers.', B22(9)),
    'ccc': ('Includes nonrecourse marketing loans for wheat, corn, sorghum, barley, oats, cotton, rice, soybeans and other '
            'listed crops, wool and mohair.', B22(4)),
    'farm_related_income': ('Gross income from farm-related sources before taxes and expenses, from sales of farm byproducts '
                            'and other sales and services closely related to the principal functions of the farm business.',
                            B22(20)),
    'depreciation': ('Depreciation is a capital expense. It is not included in total farm production expenses or in net cash '
                     'farm income.', B22(5)),
    'hemp': ('Added to the field crops and nursery sections in 2022. In 2017 and prior years, hemp was included in other '
             'crops.', B22(10)),
    'short_woody': ('Short rotation woody crops grow from seed to a mature tree in 10 years or less, for use by the paper or '
                    'pulp industry or as engineered wood. Does not include lumber.', B22(17)),
    'land_use_practices': ('Includes all agricultural land used for the production of agricultural commodities: tile and '
                           'ditch drainage, conservation easements, no-till, reduced and intensive tillage, cover crops.',
                           B22(11)),
    'internet': ('The number of farms that reported using personal computers, laptops, or mobile devices to access the '
                 'internet.', B22(10)),
    'energy': ('Renewable energy producing systems produce power, heat, or mechanical energy by converting resources either '
               'to electricity or to motor power.', B22(17)),
    'aquaculture': ('The farming of fish, crustaceans, mollusks, and other aquaculture products, with some form of '
                    'intervention in the rearing process.', B22(3)),
    'field_crops': ('Excludes potatoes unless specified.', QS(3)),
    'vegetables': ('Includes potatoes unless specified. Exception: 2002 and 1997 census vegetable totals do not include '
                   'potatoes.', QS(4)),
    'fruit': ('Fruit includes berries unless specified.', QS(3)),
    'horticulture': ('Includes floriculture, nursery, mushrooms, sod, food crops grown under protection, propagative material, '
                     'transplants, Christmas trees, vegetable and flower seeds, etc. Excludes vegetables, fruits, and tree '
                     'nuts grown in the open.', QS(3)),
    'livestock': ('Refers only to cattle, hogs, sheep, and goats. Excludes aquaculture, dairy, poultry, and specialty '
                  'animals.', QS(3)),
    'specialty': ('Includes equine, mink, bees, bison, deer, alpacas, etc. Excludes aquaculture, dairy, livestock, and '
                  'poultry.', QS(4)),
    'crop_totals': ('Total sales, index, or other attribute, for all crops. Includes horticultural crops unless specified.',
                    QS(2)),
    'animal_totals': ('Total sales, expense, index, or other attribute, for all animals and animal products.', QS(2)),
    'commodity_totals': ('All items (crops, animals, and products) produced on, or sold by, farm operations.', QS(2)),
    'grain': ('Includes oilseeds and pulse crops.', QS(3)),
    'haylage': ('Includes green chop.', QS(3)),
    'milk': ('From cows unless specified.', QS(3)),
    'rent': ('Refers to both cash rent and share rent. For land and buildings, includes grazing fees.', QS(4)),
    'propagative': ('Consists of liners, plug seedlings, tissue cultured plantlets, cuttings, and prefinished plants.', QS(4)),
    'not_specified': ('Not Specified indicates there is no additional information for the domain.', QS(3)),
    'inst_res_res': ('Data for these farms combined into a single category. Includes governmental units, experimental farms, '
                     'grazing associations, and American Indian Reservation farms and grazing land.', QS(3)),
    'inst_res_res_other': ('Institutional, research and reservation farms plus cooperatives, estates, and trusts.', QS(3)),
    'hired_manager': ('Someone who receives a wage to manage the farm operation.', B22(10)),
    'mrkt_value': ('The gross market value before taxes and production expenses of all agricultural products sold or removed '
                   'from the place, regardless of who received the payment.', B22(12)),
    'cv': ('Coefficient of variation: ratio of the standard error to the estimate, expressed as a percent.', QS(2)),
    'noncitrus': ('Non-citrus includes berries unless specified.', QS(3)),
    'temples': ('Temples are recorded under tangerines.', B22(2)),
}
COMMODITY_HELP = {  # COMMODITY_DESC -> definition key
    'PRODUCERS': 'producer', 'PRODUCERS, PRINCIPAL': 'principal_producer', 'PRODUCERS, PRIMARY': 'primary_producer',
    'PRODUCERS, (EXCL PRINCIPAL)': 'nonprincipal_producer', 'OPERATORS': 'operators',
    'OPERATORS, PRINCIPAL': 'principal_operator', 'OPERATORS, SECOND': 'operators', 'OPERATORS, THIRD': 'operators',
    'FARM OPERATIONS': 'operations', 'COMMODITY TOTALS': 'commodity_totals', 'CROP TOTALS': 'crop_totals',
    'ANIMAL TOTALS': 'animal_totals', 'VEGETABLE TOTALS': 'vegetables', 'FRUIT & TREE NUT TOTALS': 'fruit',
    'FRUIT TOTALS': 'fruit', 'NON-CITRUS TOTALS': 'noncitrus', 'HORTICULTURE TOTALS': 'horticulture',
    'SPECIALTY ANIMAL TOTALS': 'specialty', 'AQUACULTURE TOTALS': 'aquaculture', 'EXPENSE TOTALS': 'expenses',
    'INCOME, NET CASH FARM': 'net_cash_income', 'INCOME, FARM-RELATED': 'farm_related_income',
    'GOVT PROGRAMS': 'gov_payments', 'CCC LOANS': 'ccc', 'DEPRECIATION': 'depreciation', 'HEMP': 'hemp',
    'SHORT TERM WOODY TREES': 'short_woody', 'PRACTICES': 'land_use_practices', 'INTERNET': 'internet',
    'ENERGY': 'energy', 'GRAIN': 'grain', 'HAYLAGE': 'haylage', 'MILK': 'milk', 'RENT': 'rent',
    'PROPAGATIVE MATERIAL': 'propagative', 'TEMPLES': 'temples',
}


def H(key):
    t, s = D[key]
    return {'help': t, 'source': s}


# ---------------------------------------------------------------- topics (17)
TOPIC = {
    'FIELD CROPS': ('Field crops', 'field_crops'), 'PRODUCERS': ('Producers', 'producer'),
    'FARMS & LAND & ASSETS': ('Farms, land and assets', None), 'VEGETABLES': ('Vegetables', 'vegetables'),
    'FRUIT & TREE NUTS': ('Fruit and tree nuts', 'fruit'), 'OPERATORS': ('Operators (before 2017)', 'operators'),
    'HORTICULTURE': ('Horticulture', 'horticulture'), 'EXPENSES': ('Expenses', 'expenses'), 'INCOME': ('Income', None),
    'LIVESTOCK': ('Livestock', 'livestock'), 'POULTRY': ('Poultry', None), 'SPECIALTY': ('Specialty animals', 'specialty'),
    'CROP TOTALS': ('Crop totals', 'crop_totals'), 'ANIMAL TOTALS': ('Animal totals', 'animal_totals'),
    'ENERGY': ('Energy', 'energy'), 'DAIRY': ('Dairy', None), 'AQUACULTURE': ('Aquaculture', 'aquaculture'),
}

# ---------------------------------------------------------------- measures: STATISTICCAT|UNIT -> (label, unit, help key)
FARMS = 'farms'
MEASURE = {
    'OPERATIONS|OPERATIONS': ('Number of farms', FARMS, 'operations'),
    'OPERATIONS|PCT OF FARM OPERATIONS': ('Farms, percent of all farms', 'percent of farms', 'operations'),
    'PRODUCERS|PRODUCERS': ('Number of producers', 'producers', 'producer'),
    'OPERATORS|OPERATORS': ('Number of operators', 'operators', 'operators'),
    'AREA HARVESTED|ACRES': ('Acres harvested', 'acres', 'acres_harvested'),
    'AREA HARVESTED|OPERATIONS': ('Farms with acres harvested', FARMS, 'operations'),
    'AREA HARVESTED|TREES': ('Trees harvested', 'trees', None),
    'AREA NOT HARVESTED|ACRES': ('Acres not harvested', 'acres', None),
    'AREA NOT HARVESTED|OPERATIONS': ('Farms with acres not harvested', FARMS, 'operations'),
    'AREA OPERATED|ACRES': ('Acres operated', 'acres', 'farm_size'),
    'AREA OPERATED|ACRES / OPERATION': ('Acres operated per farm', 'acres per farm', 'farm_size'),
    'AREA OPERATED|OPERATIONS': ('Farms with acres operated', FARMS, 'operations'),
    'AREA|ACRES': ('Acres', 'acres', None),
    'AREA|OPERATIONS': ('Farms with acres', FARMS, 'operations'),
    'AREA|PCT OF AG LAND': ('Acres, percent of agricultural land', 'percent of agricultural land', None),
    'AREA|PCT OF FARM OPERATIONS': ('Acres, percent of farms', 'percent of farms', None),
    'AREA BEARING & NON-BEARING|ACRES': ('Bearing and nonbearing acres', 'acres', None),
    'AREA BEARING & NON-BEARING|OPERATIONS': ('Farms with bearing and nonbearing acres', FARMS, 'operations'),
    'AREA BEARING|ACRES': ('Bearing acres', 'acres', None),
    'AREA BEARING|OPERATIONS': ('Farms with bearing acres', FARMS, 'operations'),
    'AREA NON-BEARING|ACRES': ('Nonbearing acres', 'acres', None),
    'AREA NON-BEARING|OPERATIONS': ('Farms with nonbearing acres', FARMS, 'operations'),
    'AREA IN PRODUCTION|ACRES': ('Acres in production', 'acres', None),
    'AREA IN PRODUCTION|SQ FT': ('Square feet in production', 'square feet', None),
    'AREA IN PRODUCTION|OPERATIONS': ('Farms with area in production', FARMS, 'operations'),
    'AREA GROWN|ACRES': ('Acres grown', 'acres', None),
    'AREA GROWN|OPERATIONS': ('Farms with acres grown', FARMS, 'operations'),
    'SALES|$': ('Sales in dollars', 'dollars', 'mrkt_value'),
    'SALES|$ / OPERATION': ('Sales per farm', 'dollars per farm', 'mrkt_value'),
    'SALES|HEAD': ('Head sold', 'head', None),
    'SALES|OPERATIONS': ('Farms with sales', FARMS, 'operations'),
    'SALES|PCT OF FARM SALES': ('Sales, percent of farm sales', 'percent of farm sales', None),
    'SALES|PCT OF FARM OPERATIONS': ('Sales, percent of farms', 'percent of farms', None),
    'SALES FOR SLAUGHTER|HEAD': ('Head sold for slaughter', 'head', None),
    'SALES FOR SLAUGHTER|OPERATIONS': ('Farms with sales for slaughter', FARMS, 'operations'),
    'SALES & DISTRIBUTION|$': ('Sales and distribution in dollars', 'dollars', None),
    'SALES & DISTRIBUTION|OPERATIONS': ('Farms with sales and distribution', FARMS, 'operations'),
    'EXPENSE|$': ('Expense in dollars', 'dollars', 'expenses'),
    'EXPENSE|$ / OPERATION': ('Expense per farm', 'dollars per farm', 'expenses'),
    'EXPENSE|OPERATIONS': ('Farms with expense', FARMS, 'operations'),
    'RECEIPTS|$': ('Receipts in dollars', 'dollars', None),
    'RECEIPTS|$ / OPERATION': ('Receipts per farm', 'dollars per farm', None),
    'RECEIPTS|OPERATIONS': ('Farms with receipts', FARMS, 'operations'),
    'NET INCOME|$': ('Net income in dollars', 'dollars', 'net_cash_income'),
    'NET INCOME|$ / OPERATION': ('Net income per farm', 'dollars per farm', 'net_cash_income'),
    'NET INCOME|OPERATIONS': ('Farms with net income', FARMS, 'operations'),
    'GAIN|OPERATIONS': ('Farms with net gains', FARMS, 'net_cash_income'),
    'GAIN|$ / OPERATION': ('Net gain per farm', 'dollars per farm', 'net_cash_income'),
    'LOSS|OPERATIONS': ('Farms with net losses', FARMS, 'net_cash_income'),
    'LOSS|$ / OPERATION': ('Net loss per farm', 'dollars per farm', 'net_cash_income'),
    'ASSET VALUE|$': ('Asset value in dollars', 'dollars', None),
    'ASSET VALUE|$ / OPERATION': ('Asset value per farm', 'dollars per farm', None),
    'ASSET VALUE|$ / ACRE': ('Asset value per acre', 'dollars per acre', None),
    'ASSET VALUE|OPERATIONS': ('Farms with asset value', FARMS, 'operations'),
    'INVENTORY|HEAD': ('Inventory in head', 'head', None),
    'INVENTORY|NUMBER': ('Inventory in number', 'number', None),
    'INVENTORY|COLONIES': ('Inventory in colonies', 'colonies', None),
    'INVENTORY|OPERATIONS': ('Farms with inventory', FARMS, 'operations'),
    'PRODUCTION|TONS': ('Production in tons', 'tons', None),
    'PRODUCTION|TONS, DRY BASIS': ('Production in tons, dry basis', 'tons, dry basis', None),
    'PRODUCTION|BU': ('Production in bushels', 'bushels', None),
    'PRODUCTION|LB': ('Production in pounds', 'pounds', None),
    'PRODUCTION|CWT': ('Production in hundredweight', 'hundredweight', None),
    'PRODUCTION|BALES': ('Production in bales', 'bales', None),
    'PRODUCTION|GALLONS': ('Production in gallons', 'gallons', None),
    'PRODUCTION|OPERATIONS': ('Farms with production', FARMS, 'operations'),
    'YIELD|BU / ACRE': ('Yield in bushels per acre', 'bushels per acre', None),
    'YIELD|TONS / ACRE': ('Yield in tons per acre', 'tons per acre', None),
    'YIELD|CWT / ACRE': ('Yield in hundredweight per acre', 'hundredweight per acre', None),
    'YIELD|BALES / ACRE': ('Yield in bales per acre', 'bales per acre', None),
    'YIELD|LB / ACRE': ('Yield in pounds per acre', 'pounds per acre', None),
    'TREATED|ACRES': ('Acres treated', 'acres', None),
    'TREATED|OPERATIONS': ('Farms with acres treated', FARMS, 'operations'),
    'CAPACITY|BU': ('Capacity in bushels', 'bushels', None),
    'CAPACITY|BU / OPERATION': ('Capacity per farm', 'bushels per farm', None),
    'CAPACITY|OPERATIONS': ('Farms with capacity', FARMS, 'operations'),
    'WORKERS|NUMBER': ('Number of workers', 'workers', 'hired_labor'),
    'WORKERS|OPERATIONS': ('Farms with workers', FARMS, 'operations'),
    'WORKERS|PCT OF FARM OPERATIONS': ('Workers, percent of farms', 'percent of farms', None),
    'DEVICES|OPERATIONS': ('Farms with devices', FARMS, 'operations'),
    'TAPS|NUMBER': ('Number of taps', 'taps', None),
    'TAPS|OPERATIONS': ('Farms with taps', FARMS, 'operations'),
    'AGE, AVG|YEARS': ('Average age', 'years', None),
    'YEARS ON PRESENT OPERATION, AVG|YEARS': ('Average years on present farm', 'years', None),
    'YEARS ON ANY OPERATION, AVG|YEARS': ('Average years on any farm', 'years', None),
    'PERSONS IN HOUSEHOLD|PERSONS': ("People living in producers' households", 'people', 'household_size'),
}

# ---------------------------------------------------------------- breakdowns: one DOMAIN part -> (label, noun used inside combined categories, help)
DOMAIN = {
    'TOTAL': ('Total (no breakdown)', None, None),
    'PRODUCERS': ('Producers', 'producers', 'producer'),
    'PRODUCERS, PRINCIPAL': ('Principal producers', 'principal producers', 'principal_producer'),
    'PRODUCERS, AGE': ('Producer age', 'age', None),
    'PRODUCERS, PRINCIPAL, AGE': ('Principal producer age', 'age', None),
    'PRODUCERS, ON ANY OPERATION': ('Producer years on any farm', 'years on any farm', 'beginning'),
    'PRODUCERS, PRINCIPAL, ON ANY OPERATION': ('Principal producer years on any farm', 'years on any farm', 'beginning'),
    'OPERATORS': ('Operators', 'operators', 'operators'),
    'OPERATORS, PRINCIPAL': ('Principal operators', 'principal operators', 'principal_operator'),
    'OPERATORS, PRINCIPAL, ON PRESENT OPERATION': ('Principal operator years on present farm', 'years on present farm', None),
    'OPERATORS, PRINCIPAL, HOUSEHOLD INCOME': ('Principal operator household income from farming', 'household income', None),
    'ORGANIZATION': ('Legal status', 'legal status', 'legal_status'),
    'TENURE': ('Land tenure', 'tenure', 'tenure'),
    'TYPOLOGY': ('Farm typology', 'typology', 'typology'),
    'NAICS CLASSIFICATION': ('Farm type (NAICS)', 'farm type', 'naics'),
    'ECONOMIC CLASS': ('Economic class', 'economic class', 'economic_class'),
    'FARM SALES': ('Farm sales class', 'farm sales', 'farm_sales'),
    'SALES': ('Sales class', 'sales', None),
    'VALUE': ('Asset value class', 'asset value', None),
    'EXPENSE': ('Expense class', 'expense', 'expenses'),
    'NET GAIN': ('Net gain class', 'net gain', 'net_cash_income'),
    'NET LOSS': ('Net loss class', 'net loss', 'net_cash_income'),
    'AREA OPERATED': ('Farm size class', 'farm size', 'farm_size'),
    'AREA HARVESTED': ('Acres harvested class', 'acres harvested', 'acres_harvested'),
    'AREA HARVESTED, FRESH MARKET & PROCESSING': ('Acres harvested for fresh market and processing class',
                                                  'acres harvested for fresh market and processing', None),
    'AREA CROPLAND, HARVESTED': ('Harvested cropland class', 'harvested cropland', None),
    'AREA BEARING & NON-BEARING': ('Bearing and nonbearing acres class', 'bearing and nonbearing acres', None),
    'AREA IN PRODUCTION': ('Area in production class', 'area in production', None),
    'AREA GROWN': ('Acres grown class', 'acres grown', None),
    'HOUSEHOLDS SHARING NET INCOME': ('Households sharing net income', 'households sharing net income', 'households_sharing'),
    'HOUSEHOLD SIZE': ('Household size', 'household size', 'household_size'),
    'PRODUCER DECISIONMAKING': ('Producer involvement in decisions', 'decisions', 'decisionmaking'),
    'CONCENTRATION': ('Concentration by farm sales', 'concentration', None),
    'ORGANIC STATUS': ('Organic status', 'organic status', 'organic'),
    'IRRIGATION STATUS': ('Irrigation status', 'irrigation', 'irrigated'),
    'LABOR': ('Labor', 'labor', 'hired_labor'),
    'FERTILIZER': ('Fertilizer', 'fertilizer', None),
    'CHEMICAL, INSECTICIDE': ('Insecticides', 'insecticides', None),
    'CHEMICAL, HERBICIDE': ('Herbicides', 'herbicides', None),
    'CHEMICAL, FUNGICIDE': ('Fungicides', 'fungicides', None),
    'CHEMICAL, OTHER': ('Other chemicals', 'other chemicals', None),
    'INVENTORY': ('Inventory class', 'inventory', None),
    'INVENTORY OF CATTLE, INCL CALVES': ('Cattle and calves inventory class', 'cattle and calves inventory', None),
    'INVENTORY OF BEEF COWS': ('Beef cow inventory class', 'beef cow inventory', None),
    'INVENTORY OF MILK COWS': ('Milk cow inventory class', 'milk cow inventory', None),
    'INVENTORY OF HOGS': ('Hog inventory class', 'hog inventory', None),
    'SALES OF CATTLE, INCL CALVES': ('Cattle and calves sales class', 'cattle and calves sales', None),
    'SALES OF HOGS': ('Hog sales class', 'hog sales', None),
    'SALES & DISTRIBUTION': ('Sales and distribution class', 'sales and distribution', None),
    'TAPS': ('Number of taps class', 'taps', None),
    'CAPACITY': ('Storage capacity class', 'capacity', None),
}
DOMAIN_ORDER = {k: i for i, k in enumerate(DOMAIN)}

# ---------------------------------------------------------------- category vocabularies
ROLE = {  # category prefix -> (singular, plural)
    'PRODUCERS': ('producer', 'producers'), 'PRODUCERS, PRINCIPAL': ('principal producer', 'principal producers'),
    'OPERATORS': ('operator', 'operators'), 'OPERATORS, PRINCIPAL': ('principal operator', 'principal operators'),
    'PRODUCERS, AGE': ('producer', 'producers'), 'PRODUCERS, PRINCIPAL, AGE': ('principal producer', 'principal producers'),
    'PRODUCERS, ON ANY OPERATION': ('producer', 'producers'),
    'PRODUCERS, PRINCIPAL, ON ANY OPERATION': ('principal producer', 'principal producers'),
    'OPERATORS, PRINCIPAL, ON PRESENT OPERATION': ('principal operator', 'principal operators'),
    'OPERATORS, PRINCIPAL, HOUSEHOLD INCOME': ('principal operator', 'principal operators'),
}
RACES = ['AMERICAN INDIAN OR ALASKA NATIVE', 'ASIAN', 'BLACK OR AFRICAN AMERICAN',
         'NATIVE HAWAIIAN OR OTHER PACIFIC ISLANDER', 'WHITE', 'MULTI-RACE']
RACE_LABEL = {'AMERICAN INDIAN OR ALASKA NATIVE': 'American Indian or Alaska Native', 'ASIAN': 'Asian',
              'BLACK OR AFRICAN AMERICAN': 'Black or African American',
              'NATIVE HAWAIIAN OR OTHER PACIFIC ISLANDER': 'Native Hawaiian or Other Pacific Islander', 'WHITE': 'White'}
NASS_TYPOS = {'ALSAKA': 'ALASKA', 'ITHER RACES': 'OTHER RACES', 'COPORATION': 'CORPORATION'}

ORGANIZATION = [  # (raw, label, help)
    ('TAX PURPOSES, FAMILY & INDIVIDUAL', 'Family or individual (sole proprietorship)', None),
    ('TAX PURPOSES, PARTNERSHIP', 'Partnership', None),
    ('TAX PURPOSES, PARTNERSHIP, REGISTERED UNDER STATE LAW', 'Partnership registered under state law', None),
    ('TAX PURPOSES, CORPORATION', 'Corporation', None),
    ('TAX PURPOSES, CORPORATION, FAMILY HELD', 'Family-held corporation', None),
    ('TAX PURPOSES, CORPORATION, FAMILY HELD, LE 10 STOCKHOLDERS', 'Family-held corporation, 10 or fewer stockholders', None),
    ('TAX PURPOSES, CORPORATION, (EXCL FAMILY HELD)', 'Corporation other than family held', None),
    ('TAX PURPOSES, CORPORATION, (EXCL FAMILY HELD), LE 10 STOCKHOLDERS',
     'Corporation other than family held, 10 or fewer stockholders', None),
    ('INSTITUTIONAL & RESEARCH & RESERVATION', 'Institutional, research and reservation', 'inst_res_res'),
    ('TAX PURPOSES, INSTITUTIONAL & RESEARCH & RESERVATION & OTHER', 'Institutional, research, reservation and other',
     'inst_res_res_other'),
]
TENURE = [('FULL OWNER', 'Full owner'), ('PART OWNER', 'Part owner'), ('TENANT', 'Tenant')]
TYPOLOGY = [
    ('FAMILY FARMS, GCFI (LESS THAN 150,000 $)', 'Family farms, gross cash farm income less than $150,000'),
    ('FAMILY FARMS, GCFI (LESS THAN 150,000 $), PRIMARY OCCUPATION, FARMING',
     'Family farms, gross cash farm income less than $150,000, primary occupation farming'),
    ('FAMILY FARMS, GCFI (150,000 TO 349,999 $)', 'Family farms, gross cash farm income $150,000 to $349,999'),
    ('FAMILY FARMS, GCFI (150,000 TO 349,999 $), PRIMARY OCCUPATION, FARMING',
     'Family farms, gross cash farm income $150,000 to $349,999, primary occupation farming'),
    ('FAMILY FARMS, GCFI (LESS THAN 350,000 $), PRIMARY OCCUPATION, EXCL FARMING',
     'Family farms, gross cash farm income less than $350,000, primary occupation other than farming'),
    ('FAMILY FARMS, GCFI (LESS THAN 350,000 $), RETIREMENT',
     'Family farms, gross cash farm income less than $350,000, producer retired'),
    ('FAMILY FARMS, GCFI (350,000 TO 999,999 $)', 'Family farms, gross cash farm income $350,000 to $999,999'),
    ('FAMILY FARMS, GCFI (1,000,000 TO 4,999,999 $)', 'Family farms, gross cash farm income $1,000,000 to $4,999,999'),
    ('FAMILY FARMS, GCFI (5,000,000 OR MORE $)', 'Family farms, gross cash farm income $5,000,000 or more'),
    ('EXCL FAMILY FARMS', 'Nonfamily farms'),
]
# NAICS titles (2017 NAICS, as used by the census); help where 2022 Appendix B (pp. B-6, B-7) explains the class.
NAICS = {
    '111': 'Crop production', '1111': 'Oilseed and grain farming', '11111': 'Soybean farming',
    '11112': 'Oilseed (except soybean) farming', '11113': 'Dry pea and bean farming', '11114': 'Wheat farming',
    '11115': 'Corn farming', '11116': 'Rice farming', '11119': 'Other grain farming',
    '1112': 'Vegetable and melon farming', '111211': 'Potato farming',
    '111219': 'Other vegetable (except potato) and melon farming', '1113': 'Fruit and tree nut farming',
    '11131': 'Orange groves', '11132': 'Citrus (except orange) groves', '11133': 'Noncitrus fruit and tree nut farming',
    '111331': 'Apple orchards', '111332': 'Grape vineyards', '111333': 'Strawberry farming',
    '111334': 'Berry (except strawberry) farming', '111335': 'Tree nut farming',
    '111336': 'Fruit and tree nut combination farming', '111339': 'Other noncitrus fruit farming',
    '1114': 'Greenhouse, nursery, and floriculture production', '11141': 'Food crops grown under cover',
    '11142': 'Nursery and floriculture production', '111421': 'Nursery and tree production',
    '111422': 'Floriculture production', '1119': 'Other crop farming', '11191': 'Tobacco farming',
    '11192': 'Cotton farming', '11193': 'Sugarcane farming', '11194': 'Hay farming', '11199': 'All other crop farming',
    '11193 & 11194 & 11199': 'Sugarcane, hay, and all other crop farming',
    '112': 'Animal production and aquaculture', '1121': 'Cattle ranching and farming',
    '11211': 'Beef cattle ranching and farming, including feedlots', '112111': 'Beef cattle ranching and farming',
    '112112': 'Cattle feedlots', '11212': 'Dairy cattle and milk production', '1122': 'Hog and pig farming',
    '1123': 'Poultry and egg production', '11231': 'Chicken egg production',
    '11232': 'Broilers and other meat type chicken production', '11233': 'Turkey production',
    '11234': 'Poultry hatcheries', '11239': 'Other poultry production', '1124': 'Sheep and goat farming',
    '11241': 'Sheep farming', '11242': 'Goat farming', '1125': 'Aquaculture',
    '1125 & 1129': 'Aquaculture and other animal production', '1129': 'Other animal production',
    '11291': 'Apiculture', '11292': 'Horses and other equine production',
    '11293': 'Fur-bearing animal and rabbit production', '11299': 'All other animal production',
}
NAICS_HELP = {  # 2022 Appendix B wording
    '1111': ('Establishments primarily engaged in growing oilseed and/or grain crops and/or producing oilseed and grain '
             'seeds. Includes corn silage and grain silage.', 6),
    '1112': ('Establishments primarily engaged in growing vegetables and/or melon crops, producing vegetable and melon '
             'seeds, and growing vegetable and/or melon bedding plants.', 6),
    '1113': ('Establishments primarily engaged in growing fruit and/or tree nut crops.', 6),
    '1114': ('Establishments primarily engaged in growing crops of any kind under cover and/or growing nursery stock and '
             'flowers. Includes short rotation woody crops and Christmas trees with a cycle of 10 years or less.', 7),
    '1119': ('Establishments primarily engaged in growing crops such as tobacco, cotton, sugarcane, hay, sugarbeets, '
             'peanuts, agave, herbs and spices, and hay and grass seeds, or a combination of crops with no one crop or '
             'family of crops accounting for one-half of agricultural production.', 7),
    '11199': ('Establishments primarily engaged in growing crops other than those classified elsewhere, or a combination of '
              'crops with no one crop or family of crops accounting for one-half of agricultural production.', 7),
    '112': ('Establishments are classified here when animal production accounts for one-half or more of the '
            'establishment\'s total agricultural production.', 7),
    '112111': ('Establishments primarily engaged in raising cattle, including cattle for dairy herd replacements. '
               'Pastureland-only farms with 100 or more acres of pastureland are classified as all other animal '
               'production (11299).', 7),
    '112112': ('Establishments primarily engaged in feeding cattle for fattening.', 7),
    '11212': ('Establishments primarily engaged in milking dairy cattle.', 7),
    '1122': ('Establishments primarily engaged in raising hogs and pigs.', 7),
    '1123': ('Establishments primarily engaged in breeding, hatching, and raising poultry for meat or egg production.', 7),
    '1124': ('Establishments primarily engaged in raising sheep, lambs, and goats, or feeding lambs for fattening.', 7),
    '1125': ('Establishments primarily engaged in the farm raising of finfish, shellfish, or any other kind of animal '
             'aquaculture.', 7),
    '1129': ('Establishments primarily engaged in raising animals and insects other than cattle, hogs and pigs, poultry, '
             'sheep and goats, and aquaculture, such as bees, horses and other equine, and rabbits.', 7),
}
SIMPLE = {  # other single values: prefix -> {raw: label}
    'IRRIGATION STATUS': {'ANY ON OPERATION': 'Any irrigation on the farm',
                          'HARVESTED CROPLAND IS ENTIRELY IRRIGATED': 'Harvested cropland entirely irrigated',
                          'NONE ON OPERATION': 'No irrigation on the farm'},
    'LABOR': {'INCL HIRED WORKERS': 'Including hired workers', 'ONLY CONTRACT': 'Contract labor only'},
    'ORGANIC STATUS': {'NOP USDA CERTIFIED & EXEMPT': 'USDA organic, certified or exempt',
                       'NOP STANDARDS': 'USDA National Organic Program standards'},
    'FERTILIZER': {'TOTAL': 'All fertilizer', 'MANURE': 'Manure', 'ORGANIC': 'Organic fertilizer'},
    'CHEMICAL, INSECTICIDE': {'EXCL NEMATICIDES': 'Insecticides other than nematicides', 'NEMATICIDES': 'Nematicides'},
    'CHEMICAL, HERBICIDE': {'TOTAL': 'Herbicides'}, 'CHEMICAL, FUNGICIDE': {'TOTAL': 'Fungicides'},
    'CHEMICAL, OTHER': {'TOTAL': 'Other chemicals'},
    'PRODUCER DECISIONMAKING': {'DAY TO DAY DECISIONS': 'Day-to-day decisions',
                                'LAND USE OR CROP DECISIONS': 'Land use or crop decisions',
                                'LIVESTOCK DECISIONS': 'Livestock decisions',
                                'RECORD KEEPING OR FINANCIAL MGMT': 'Record keeping or financial management',
                                'ESTATE OR SUCCESSION PLANNING': 'Estate or succession planning',
                                'MARKETING DECISIONS': 'Marketing decisions'},
}

# ---------------------------------------------------------------- who (values of build.py's WHO_ORDER, same order)
_COMB = ', alone or combined with other races'
WHO = [  # (value, label, help key)
    ('All producers', 'All producers', 'producer'),
    ('Female', 'Female producers', 'female_count'),
    ('Male', 'Male producers', None),
    ('Hispanic', 'Hispanic, Latino or Spanish origin producers', 'hispanic'),
    ('American Indian or Alaska Native', 'American Indian or Alaska Native producers', 'race'),
    ('Asian', 'Asian producers', 'race'),
    ('Black or African American', 'Black or African American producers', 'race'),
    ('Native Hawaiian or Other Pacific Islander', 'Native Hawaiian or Other Pacific Islander producers', 'race'),
    ('White', 'White producers', 'race'),
    ('More than one race', 'Producers reporting more than one race', 'multi_race'),
    ('American Indian or Alaska Native (alone or combined)', 'American Indian or Alaska Native producers' + _COMB, 'race'),
    ('Asian (alone or combined)', 'Asian producers' + _COMB, 'race'),
    ('Black or African American (alone or combined)', 'Black or African American producers' + _COMB, 'race'),
    ('Native Hawaiian or Other Pacific Islander (alone or combined)',
     'Native Hawaiian or Other Pacific Islander producers' + _COMB, 'race'),
    ('White (alone or combined)', 'White producers' + _COMB, 'race'),
    ('Under 35', 'Producers under 35', None),
    ('35 to 64', 'Producers 35 to 64', None),
    ('65 and over', 'Producers 65 and over', None),
    ('New and beginning', 'New and beginning producers', 'beginning'),
    ('Veterans', 'Producers with military service', 'military'),
    ('Other producer groups', 'Other producer groups', None),
]

CODE = {  # symbols used in the census tables
    '(D)': ('Withheld', 'Withheld to avoid disclosing data for individual farms.', I22),
    '(Z)': ('Less than half of the unit shown', 'Less than half of the unit shown.', I22),
    '(X)': ('Not applicable', 'Not applicable.', I22),
    '(NA)': ('Not available', 'Not available.', I22),
    '(H)': ('Coefficient of variation 99.95 percent or more',
            'Coefficient of variation is greater than or equal to 99.95 percent or the standard error is greater than or '
            'equal to 99.95 percent of mean.', I22),
    '(L)': ('Coefficient of variation less than 0.05 percent',
            'Coefficient of variation is less than 0.05 percent or the standard error is less than 0.05 percent of the '
            'mean.', I22),
    '(S)': ('Too few reports for an estimate', 'Insufficient number of reports to establish an estimate.', QS(1)),
    '(IC)': ('Independent city', 'Independent city.', I22),
    '-': ('Zero', 'Represents zero.', I22),
}

# ---------------------------------------------------------------- text helpers
PROPER = {'christmas': 'Christmas', 'brussels': 'Brussels', 'k-early': 'K-Early', 'usda': 'USDA', 'naics': 'NAICS',
          'american': 'American', 'indian': 'Indian', 'alaska': 'Alaska', 'hawaiian': 'Hawaiian', 'pacific': 'Pacific',
          'islander': 'Islander', 'asian': 'Asian', 'african': 'African', 'hispanic': 'Hispanic', 'latino': 'Latino',
          'spanish': 'Spanish', 'commodity credit corporation': 'Commodity Credit Corporation'}


def sentence(s):
    s = s.lower()
    for k, v in PROPER.items():
        s = re.sub(rf'\b{re.escape(k)}\b', v, s)
    return s[:1].upper() + s[1:]


def lower_first(s):
    w = s.split(' ', 1)[0]
    if w in PROPER.values() or w.isupper() or not w[:1].isalpha():
        return s
    return s[:1].lower() + s[1:]


def generic(raw):
    """Fallback for names: '&' -> 'and', 'X, OTHER' -> 'Other x', NASS abbreviations spelled out, sentence case."""
    s = raw
    m = re.fullmatch(r'(.+), OTHER', s)
    if m: s = 'OTHER ' + m.group(1)
    s = s.replace(' & ', ' AND ').replace('&', ' AND ')
    s = re.sub(r'\(EXCL ([^)]*)\)', r'EXCLUDING \1', s)
    s = re.sub(r'\bEXCL\b', 'EXCLUDING', s)
    s = re.sub(r'\bINCL\b', 'INCLUDING', s)
    s = re.sub(r'\bGOVT\b', 'GOVERNMENT', s)
    s = re.sub(r'\bAG\b', 'AGRICULTURAL', s)
    s = re.sub(r'\bMGMT\b', 'MANAGEMENT', s)
    return sentence(re.sub(r'\s+', ' ', s).strip())


def money(n): return '$' + n


def parts(s):
    """'A: (x) AND B: (y (z))' -> [('A','x'),('B','y (z)')], balancing parentheses."""
    out, i = [], 0
    while i < len(s):
        j = s.index(': (', i)
        k, depth = j + 3, 1
        while depth:
            depth += {'(': 1, ')': -1}.get(s[k], 0)
            k += 1
        out.append((s[i:j], s[j + 3:k - 1]))
        i = k
        if s.startswith(' AND ', i): i += 5
        elif s.startswith(': (', i):  # NASS repeated a value: 'X: (v): (v)'
            k2 = s.index(')', i) + 1
            i = k2
        elif i < len(s): raise ValueError(s)
    return out


# ranges: 'LESS THAN 1,000 $', '1,000 TO 2,499 $', '1,000,000 OR MORE $', '2 FEMALE PRODUCERS'
RANGE = re.compile(r'^(LESS THAN )?([\d,]+(?:\.\d+)?)(?: TO ([\d,]+(?:\.\d+)?))?( OR MORE)? (.+)$')
UNIT_WORDS = {'ACRES': 'acres', 'HEAD': 'head', 'TAPS': 'taps', 'BU': 'bushels', 'SQ FT': 'square feet',
              'YEARS': 'years', 'HOUSEHOLDS': 'households', 'PERSONS LIVING IN HOUSEHOLD': 'people living in household',
              'PCT FROM FARMING': 'percent from farming'}
SINGULAR = {'taps': 'tap', 'households': 'household', 'people living in household': 'person living in household',
            'years': 'year'}
UNIT_RANK = {'$': 0, 'ACRES': 1, 'SQ FT': 2}


def num(x): return float(x.replace(',', ''))


def range_label(m, noun_pl, noun_sg=None, dollars=False):
    less, a, b, more, _ = m.groups()
    one = (not less and not b and not more and a == '1')
    fmt = (lambda x: '$' + x) if dollars else (lambda x: x)
    unit = '' if dollars else ' ' + (noun_sg if one and noun_sg else noun_pl)
    if less: return f'Less than {fmt(a)}{unit}'
    if more: return f'{fmt(a)} or more{unit}'
    if b: return f'{fmt(a)} to {fmt(b)}{unit}'
    return f'{fmt(a)}{unit}'


def range_key(m):
    less, a, b, more, unit = m.groups()
    lo = 0.0 if less else num(a)
    hi = num(a) - 1e-9 if less else (float('inf') if more else (num(b) if b else num(a)))
    return (UNIT_RANK.get(unit, 3), lo, hi)


def demographic(prefix, v):
    """Producer and operator characteristics, e.g. ('PRODUCERS, PRINCIPAL', 'SEX = FEMALE') -> 'Female principal producer'."""
    sg, pl = ROLE[prefix]
    for t, f in NASS_TYPOS.items(): v = v.replace(t, f)
    if v.startswith('SEX = '):
        x = v[6:].lower(); return f'{x.capitalize()} {sg}', (0, ['FEMALE', 'MALE'].index(v[6:]), 0)
    if v == 'ETHNICITY = HISPANIC':
        return f'Hispanic, Latino or Spanish origin {sg}', (1, 0, 0)
    if v.startswith('RACE = '):
        r = v[7:]; comb = r.endswith(', ALONE OR COMBINED WITH OTHER RACES')
        r = r.replace(', ALONE OR COMBINED WITH OTHER RACES', '')
        if r == 'MULTI-RACE': return f'{sg.capitalize()} reporting more than one race', (2, 5, 0)
        return (f'{RACE_LABEL[r]} {sg}' + (', alone or combined with other races' if comb else ''),
                (2, RACES.index(r), int(comb)))
    if v.startswith('MILITARY SERVICE = '):
        return f'{sg.capitalize()} with military service, active duty now or in the past', (3, 0, 0)
    if v == 'HIRED MANAGER':
        return f'Hired manager as {sg}', (4, 0, 0)
    if v.startswith('PRIMARY OCCUPATION'):
        farming = '(EXCL FARMING)' not in v
        lab = f'{sg.capitalize()}, primary occupation ' + ('farming' if farming else 'other than farming')
        age, k = '', -1
        m = re.search(r'AGE (LT|GE)? ?(\d+)(?: TO (\d+))?', v)
        if m:
            op, a, b = m.groups()
            age = {'LT': f'under {a}', 'GE': f'{a} and over'}.get(op, f'{a} to {b}')
            k = int(a) - (0.5 if op == 'LT' else 0)
            lab += f', age {age}'
        return lab, (5, int(not farming), k)
    m = RANGE.match(v)
    if m:
        unit = m.group(5)
        if prefix.endswith(', AGE'):
            return f'{sg.capitalize()} {range_label(m, "years").lower()} old', (6,) + range_key(m)[1:]
        if prefix.endswith('ON ANY OPERATION'):
            return f'{sg.capitalize()} on any farm {range_label(m, "years").lower()}', (6,) + range_key(m)[1:]
        if prefix.endswith('ON PRESENT OPERATION'):
            return f'{sg.capitalize()} on present farm {range_label(m, "years").lower()}', (6,) + range_key(m)[1:]
        if prefix.endswith('HOUSEHOLD INCOME'):
            lab = range_label(m, 'percent from farming')
            return f'{sg.capitalize()} household income {lower_first(lab)}', (6,) + range_key(m)[1:]
        q = re.fullmatch(r'(FEMALE |MALE )?(PRODUCERS|OPERATORS)', unit)
        if q:
            sex = (q.group(1) or '').lower()
            one = m.group(2) == '1' and not m.group(3) and not m.group(4)
            base = sg if one else pl
            lab = range_label(m, '', '').rstrip()
            return f'{lab} {sex}{base}', (7, ['', 'female ', 'male '].index(sex)) + range_key(m)[1:]
    raise KeyError(f'{prefix}: ({v})')


def part_label(prefix, v):
    """One 'PREFIX: (VALUE)' part -> (label, sort key)."""
    for t, f in NASS_TYPOS.items(): v = v.replace(t, f)
    if ': (' in v:  # NASS nested the domain twice: 'TENURE: (TENURE: (FULL OWNER))'
        (p2, v2), = parts(v)
        return part_label(p2, v2)
    if prefix in ROLE:
        return demographic(prefix, v)
    if prefix == 'ORGANIZATION':
        i = [o[0] for o in ORGANIZATION].index(v); return ORGANIZATION[i][1], (i,)
    if prefix == 'TENURE':
        i = [t[0] for t in TENURE].index(v); return TENURE[i][1], (i,)
    if prefix == 'TYPOLOGY':
        i = [t[0] for t in TYPOLOGY].index(v); return TYPOLOGY[i][1], (i,)
    if prefix == 'NAICS CLASSIFICATION':
        return f'{NAICS[v]} (NAICS {v.replace(" & ", ", ")})', (v.split(' ')[0].ljust(6, '0'), len(v))
    if prefix in SIMPLE:
        i = list(SIMPLE[prefix]).index(v); return SIMPLE[prefix][v], (i,)
    if prefix == 'CONCENTRATION':
        m = re.fullmatch(r'TOP (\d+) PCT OF OPERATIONS ON FARM SALES BASIS', v)
        return f'Top {m.group(1)} percent of farms by farm sales', (int(m.group(1)),)
    m = RANGE.match(v)
    if m:
        unit = m.group(5)
        if unit == '$': return range_label(m, '', dollars=True), range_key(m)
        if unit in UNIT_WORDS:
            pl = UNIT_WORDS[unit]
            return range_label(m, pl, SINGULAR.get(pl, pl)), range_key(m)
    raise KeyError(f'{prefix}: ({v})')


def category(cat):
    """DOMAINCAT_DESC -> (label, sort key). Combined categories: 'Full owner; expense: $1,000 to $4,999'."""
    if cat == 'NOT SPECIFIED': return 'Total', ((-1,),)
    ps = parts(cat.strip('"'))
    out, keys = [], []
    for n, (prefix, v) in enumerate(ps):
        lab, key = part_label(prefix, v)
        keys.append((DOMAIN_ORDER.get(prefix, 999),) + tuple(key))
        if n == 0: out.append(lab)
        else:
            noun = DOMAIN[prefix][1]
            low = lower_first(lab)
            out.append(low if prefix in ROLE or prefix in SIMPLE or prefix.startswith('CHEMICAL') else f'{noun}: {low}')
    return '; '.join(out), tuple(keys)


def breakdown(dom):
    dom = re.sub(r'(ORGANIC STATUS): \(.*\)$', r'\1', dom)  # NASS put a category inside one domain name
    ps = dom.split(' AND ')
    labs = [DOMAIN[p][0] for p in ps]
    e = {'label': labs[0] + ''.join(' and ' + lower_first(x) for x in labs[1:])}
    hk = [DOMAIN[p][2] for p in ps if DOMAIN[p][2]]
    if hk:
        e['help'] = ' '.join(D[k][0] for k in dict.fromkeys(hk))
        e['source'] = '; '.join(dict.fromkeys(D[k][1] for k in hk))
    return e


def who_label(w):
    for i, (v, lab, hk) in enumerate(WHO):
        if v == w:
            return {'label': lab, 'order': i, **(H(hk) if hk else {})}
    raise KeyError(f'who {w!r}: add it to WHO')


# ---------------------------------------------------------------- data
def distinct():
    q = lambda s: con.execute(s).fetchall()
    con = duckdb.connect()
    T = P / 'census.parquet'
    if T.exists():
        src = f"'{T}'"; cols = dict(topic='grp', commodity='commodity', measure="stat || '|' || unit",
                                    breakdown='domain', category='domaincat', who='who', code='code')
    else:  # fall back to the raw sector files (no 'who' there)
        print('census.parquet missing: using census_demographics/crops (no who values)', file=sys.stderr)
        src = '(' + ' UNION ALL '.join(f"SELECT * FROM '{P}/census_{s}.parquet' WHERE SOURCE_DESC = 'CENSUS' AND "
                                        f"YEAR BETWEEN 2002 AND 2022" for s in ('demographics', 'crops')) + ')'
        cols = dict(topic='GROUP_DESC', commodity='COMMODITY_DESC', measure="STATISTICCAT_DESC || '|' || UNIT_DESC",
                    breakdown='DOMAIN_DESC', category='DOMAINCAT_DESC', who="NULL",
                    code="CASE WHEN TRY_CAST(replace(trim(VALUE), ',', '') AS DOUBLE) IS NULL THEN trim(VALUE) END")
    return {k: q(f'SELECT {c} v, count(*) n FROM {src} WHERE {c} IS NOT NULL GROUP BY 1 ORDER BY 2 DESC')
            for k, c in cols.items()}


def build(values):
    labels = {k: {} for k in ('topic', 'commodity', 'measure', 'breakdown', 'category', 'who', 'code')}
    for v, _ in values['topic']:
        lab, hk = TOPIC.get(v, (generic(v), None))
        labels['topic'][v] = {'label': lab, **(H(hk) if hk else {})}
    for v, _ in values['commodity']:
        labels['commodity'][v] = {'label': generic(v), **(H(COMMODITY_HELP[v]) if v in COMMODITY_HELP else {})}
    for v, _ in values['measure']:
        lab, unit, hk = MEASURE[v]
        labels['measure'][v] = {'label': lab, 'unit': unit, **(H(hk) if hk else {})}
    for v, _ in values['breakdown']:
        labels['breakdown'][v] = breakdown(v)
    keyed = []
    for v, _ in values['category']:
        lab, key = category(v)
        keyed.append((key, v)); labels['category'][v] = {'label': lab}
        ps = parts(v.strip('"')) if v != 'NOT SPECIFIED' else []
        if v == 'NOT SPECIFIED': labels['category'][v].update(H('not_specified'))
        elif len(ps) == 1:
            p, x = ps[0]
            if p == 'NAICS CLASSIFICATION' and x in NAICS_HELP:
                labels['category'][v].update({'help': NAICS_HELP[x][0], 'source': B22(NAICS_HELP[x][1])})
            if p == 'ORGANIZATION':
                hk = ORGANIZATION[[o[0] for o in ORGANIZATION].index(x)][2]
                if hk: labels['category'][v].update(H(hk))
            if p == 'OPERATORS, PRINCIPAL' and x == 'HIRED MANAGER': labels['category'][v].update(H('hired_manager'))
    for i, (_, v) in enumerate(sorted(keyed, key=lambda t: t[0])):
        labels['category'][v]['order'] = i
    for v, _ in values['who']:
        labels['who'][v] = who_label(v)
    for v, (lab, hlp, src) in CODE.items():
        labels['code'][v] = {'label': lab, 'help': hlp, 'source': src}
    for v, _ in values['code']:
        if v not in labels['code']: raise KeyError(f'code {v}')
    # hand-checked overrides win, field by field
    if OVR.exists():
        for kind, entries in json.loads(OVR.read_text()).items():
            if kind.startswith('_'): continue
            for k, e in entries.items():
                if k.startswith('_'): continue
                if k not in labels[kind]: labels[kind][k] = {}
                labels[kind][k].update(e)
    return labels


if __name__ == '__main__':
    values = distinct()
    labels = build(values)
    OUT.write_text(json.dumps(labels, indent=1, ensure_ascii=False, sort_keys=False) + '\n')
    print({k: len(v) for k, v in labels.items()}, '->', OUT.relative_to(root))
    if '--review' in sys.argv:
        for kind, rows in values.items():
            print(f'\n## {kind}')
            for v, n in rows[:200]:
                e = labels[kind][v]
                print(f'{n:>9}  {v}  =>  {e["label"]}' + (f'  [order {e["order"]}]' if 'order' in e else ''))
